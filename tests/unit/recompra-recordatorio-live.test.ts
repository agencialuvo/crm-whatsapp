import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Recordatorios del Ciclo de recompra contra PostgreSQL REAL (`pnpm test:db`) y con el motor de verdad: el flujo manual
 * se encola, la cola se procesa y el mensaje sale con las variables del ciclo. Comprueba el registro, el freno por
 * ausencia, la baja, el respaldo con enlace registrado y el aislamiento por organización. También lo que solo se ve contra
 * la base: abrir el chat de quien no lo tiene, re-reclamar tras un envío fallido y traer el resultado del motor al registro.
 * Crea sus organizaciones y las borra.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("recordatorios de recompra (Postgres real, motor real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let flows: typeof import("@/server/automation/flows");
  let schemas: typeof import("@/lib/automation-schemas");
  let engine: typeof import("@/server/automation/engine");
  let worker: typeof import("@/server/automation/worker");
  let rem: typeof import("@/server/business/repurchase-reminders");
  let visits: typeof import("@/server/business/visits");
  let insights: typeof import("@/lib/salon/insights");

  const uid = Date.now().toString(36);
  const ORG = `org_rr${uid}`;
  const ORG2 = `org_rs${uid}`;
  const SERVICE = `svc_rr${uid}`;
  const TZ = "America/Lima";
  const NOW = new Date("2026-06-20T15:00:00Z"); // 10:00 en Lima, 2026-06-20
  const DAY = 86_400_000;
  let seq = 0;
  let flowId = "";
  const USER = `usr_rr${uid}`;
  const TEMPLATE = `tpl_rr${uid}`;
  const ids: Record<string, string> = {};

  const dayOf = (agoDays: number) => new Date(NOW.getTime() - agoDays * DAY).toISOString().slice(0, 10);
  const lastVisitOf = (agoDays: number) => dayOf(agoDays);

  /** Un cliente con 6 visitas cada 10 días; la última hace `lastAgo` días. */
  async function mkClient(org: string, name: string, lastAgo: number, o: { chat?: boolean; optedOut?: boolean; phone?: string | null; identity?: string; inbound?: Date } = {}) {
    const n = seq++;
    const id = `ct_rr${uid}${n}`;
    await db.insert(schema.contact).values({
      id,
      organizationId: org,
      name,
      waIdentity: o.identity ?? `rr-${uid}${n}`,
      phone: o.phone === undefined ? null : o.phone,
      ...(o.optedOut ? { optedOutAt: new Date(NOW.getTime() - DAY), optOutSource: "manual" as never } : {}),
    } as never);
    if (o.chat !== false) {
      await db.insert(schema.conversation).values({ id: `cv_rr${uid}${n}`, organizationId: org, contactId: id, lastInboundAt: o.inbound ?? new Date() });
    }
    for (let i = 0; i < 6; i++) {
      await db.insert(schema.serviceSale).values({
        id: `sls_rr${uid}${n}_${i}`,
        organizationId: org,
        contactId: id,
        customerName: name,
        serviceId: SERVICE,
        amountCents: 10_000,
        staffCommissionCents: 0,
        businessNetCents: 10_000,
        paymentMethod: "efectivo",
        createdAt: new Date(`${dayOf(lastAgo + (5 - i) * 10)}T17:00:00Z`),
      } as never);
    }
    return id;
  }

  const remindersOf = (org: string, contactId?: string) =>
    db
      .select()
      .from(schema.repurchaseReminder)
      .where(contactId ? and(eq(schema.repurchaseReminder.organizationId, org), eq(schema.repurchaseReminder.contactId, contactId)) : eq(schema.repurchaseReminder.organizationId, org));
  const launch = (extra: Record<string, unknown>) =>
    rem.launchRepurchaseReminders({ organizationId: ORG, flowId, triggeredBy: null, now: NOW, ...extra } as never);

  const sent: string[] = [];
  /** Los mensajes que «salieron», con su fila real en `message`, para poder cambiarles el estado. */
  const messageIds: string[] = [];
  const deps = () =>
    ({
      ...worker.defaultDeps(),
      // Nada llega a Meta: la plantilla se guarda como mensaje y se arma el texto con sus variables.
      sendTemplate: vi.fn(async (i: { organizationId: string; conversationId: string; variables?: string[] }) => {
        const [nombre, dias, ciclo, ultima] = i.variables ?? [];
        sent.push(`Hola ${nombre}, hace ${dias} días que no te vemos (sueles volver cada ${ciclo}). Tu última visita: ${ultima}.`);
        const id = `msg_rr${uid}${messageIds.length}`;
        await db.insert(schema.message).values({ id, organizationId: i.organizationId, conversationId: i.conversationId, direction: "out", type: "template", status: "sent" } as never);
        messageIds.push(id);
        return { messageId: id };
      }),
      sendText: vi.fn(async () => {
        throw new Error("el recordatorio no debe salir como texto libre");
      }),
      waMessageIdOf: async () => null,
    }) as import("@/server/automation/engine").Deps;
  async function drain() {
    const d = deps();
    for (let guard = 0; guard < 20; guard++) {
      const q = schema.automationQueue;
      const rows = await db.select().from(q).where(eq(q.flowId, flowId)).orderBy(q.createdAt);
      const pending = rows.find((r) => r.status === "pending" && r.scheduledFor.getTime() <= Date.now() + 1000);
      if (!pending) break;
      await engine.processRow(pending as never, d);
    }
  }

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    process.env.SALON = "on";
    ({ eq, and } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    flows = await import("@/server/automation/flows");
    schemas = await import("@/lib/automation-schemas");
    engine = await import("@/server/automation/engine");
    worker = await import("@/server/automation/worker");
    rem = await import("@/server/business/repurchase-reminders");
    visits = await import("@/server/business/visits");
    insights = await import("@/lib/salon/insights");

    // Quien pide el recordatorio es un usuario real (el registro guarda su id con FK a `user`).
    await db.insert(schema.user).values({ id: USER, name: "Dueño", email: `rr-${uid}@example.test` } as never);
    for (const org of [ORG, ORG2]) {
      await db.insert(schema.organization).values({ id: org, name: `Recompra ${org}`, slug: org.replace(/_/g, "-") });
      await db.insert(schema.service).values({ id: org === ORG ? SERVICE : `${SERVICE}b`, organizationId: org, name: "Servicio", priceCents: 10_000 });
    }
    // OJO: el servicio de la segunda organización es otro (la FK es por organización).
    await db.insert(schema.template).values({
      id: TEMPLATE,
      organizationId: ORG,
      name: `recompra_${uid}`,
      language: "es",
      category: "MARKETING",
      body: "Hola {{1}}, hace {{2}} días que no te vemos (sueles volver cada {{3}}). Tu última visita: {{4}}.",
      status: "approved",
    });
    const flow = await flows.createFlow(ORG, schemas.flowCreateSchema.parse({ name: `Recordatorio ${uid}`, triggerType: "manual" }));
    await flows.createStep(
      ORG,
      flow.id,
      schemas.stepCreateSchema.parse({
        stepType: "send_whatsapp",
        config: { templateId: TEMPLATE, variables: ["{{nombre}}", "{{dias_sin_venir}}", "{{ciclo}}", "{{ultima_visita}}"] },
        positionY: 0,
      })
    );
    await flows.updateFlow(ORG, flow.id, { active: true });
    flowId = flow.id;

    ids.ana = await mkClient(ORG, "Ana", 12); // ya le toca (ciclo 10)
    ids.beto = await mkClient(ORG, "Beto", 9); // por vencer
    ids.carla = await mkClient(ORG, "Carla", 30); // perdida
    ids.dana = await mkClient(ORG, "Dana", 12, { optedOut: true }); // baja
    ids.elsa = await mkClient(ORG, "Elsa", 12, { chat: false, identity: `bsuid:${uid}` }); // sin chat y sin número
    ids.fabio = await mkClient(ORG, "Fabio", 13);
    ids.gina = await mkClient(ORG, "Gina", 12);
    // Gina ya recibió un recordatorio de OTRA ausencia hace 3 días: dentro del enfriamiento.
    await db.insert(schema.repurchaseReminder).values({
      id: `rpr_seed${uid}`,
      organizationId: ORG,
      contactId: ids.gina,
      lastVisit: "2026-03-01",
      status: "due",
      cycleDays: 10,
      cycleSource: "global",
      daysSince: 12,
      channel: "wa_link",
      origin: "manual",
      outcome: "opened",
      createdAt: new Date(NOW.getTime() - 3 * DAY),
    });
    // ORG2: un negocio sin flujo (respaldo con enlace). Mismos datos, otra organización.
    for (const [n, name, ago, phone] of [
      ["a", "Hugo", 12, "51999000111"],
      ["b", "Ines", 12, null],
      ["c", "Jose", 12, "51999000222"],
    ] as const) {
      const id = `ct_rs${uid}${n}`;
      await db.insert(schema.contact).values({ id, organizationId: ORG2, name, waIdentity: `rs-${uid}${n}`, phone } as never);
      ids[name] = id;
      for (let i = 0; i < 6; i++) {
        await db.insert(schema.serviceSale).values({
          id: `sls_rs${uid}${n}_${i}`,
          organizationId: ORG2,
          contactId: id,
          customerName: name,
          serviceId: `${SERVICE}b`,
          amountCents: 10_000,
          staffCommissionCents: 0,
          businessNetCents: 10_000,
          paymentMethod: "efectivo",
          createdAt: new Date(`${dayOf(ago + (5 - i) * 10)}T17:00:00Z`),
        } as never);
      }
    }
  });

  afterAll(async () => {
    if (!db) return;
    // Todo cuelga de la organización con `on delete cascade`.
    for (const org of [ORG, ORG2]) await db.delete(schema.organization).where(eq(schema.organization.id, org));
    await db.delete(schema.user).where(eq(schema.user.id, USER));
  });

  it("por el motor: encola, registra, y el mensaje sale con los días sin venir, el ciclo y la última visita", async () => {
    const r = await launch({ contactIds: [ids.ana], source: "manual", triggeredBy: USER });
    expect(r).toMatchObject({ attempted: 1, enqueued: 1 });
    const [row] = await remindersOf(ORG, ids.ana);
    expect(row).toMatchObject({ channel: "engine", origin: "manual", outcome: "queued", status: "due", cycleSource: "own", daysSince: 12, flowId, userId: USER, lastVisit: lastVisitOf(12) });
    expect(row!.cycleDays).toBe(10);

    const runs = await db.select().from(schema.automationRun).where(eq(schema.automationRun.contactId, ids.ana!));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.dedupeKey).toBe(`repurchase:${lastVisitOf(12)}`);

    sent.length = 0;
    await drain();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Hola Ana, hace 12 días");
    expect(sent[0]).toContain("cada 10");
    expect(sent[0]).toMatch(/Tu última visita: \d+ de junio\./);
  });

  it("la misma ausencia no se recuerda dos veces (ni con otro lanzamiento ni con el automático)", async () => {
    const again = await launch({ contactIds: [ids.ana], source: "manual", triggeredBy: USER });
    expect(again.enqueued).toBe(0);
    expect(again.skipped).toEqual([{ contactId: ids.ana, reason: "same_episode" }]);
    expect(await remindersOf(ORG, ids.ana)).toHaveLength(1);
    expect(await db.select().from(schema.automationRun).where(eq(schema.automationRun.contactId, ids.ana!))).toHaveLength(1);
  });

  it("baja, sin número, enfriamiento y perdidos: no se envía y no queda registro", async () => {
    const r = await launch({ contactIds: [ids.dana, ids.elsa, ids.gina, ids.carla], source: "manual", triggeredBy: USER });
    expect(r.enqueued).toBe(0);
    expect(Object.fromEntries(r.skipped.map((s) => [s.contactId, s.reason]))).toEqual({
      [ids.dana!]: "opted_out",
      [ids.elsa!]: "no_phone",
      [ids.gina!]: "cooldown",
      [ids.carla!]: "not_listed", // perdida: no está en la lista de recordatorios
    });
    for (const k of ["dana", "elsa", "carla"]) expect(await remindersOf(ORG, ids[k])).toHaveLength(0);
    expect(await remindersOf(ORG, ids.gina)).toHaveLength(1); // solo el sembrado
  });

  it("el automático toma «Ya les toca» (no «Por vencer») y no repite a Ana", async () => {
    const r = await launch({ source: "auto" });
    const taken = new Set((await remindersOf(ORG)).filter((x) => x.origin === "auto").map((x) => x.contactId));
    expect(taken).toEqual(new Set([ids.fabio])); // Ana ya recordada, Beto «por vencer», Dana/Elsa/Gina frenados
    expect(r.enqueued).toBe(1);
    const [auto] = await remindersOf(ORG, ids.fabio);
    expect(auto).toMatchObject({ origin: "auto", userId: null, status: "due", daysSince: 13 });
  });

  it("el botón manual sí puede recordar a «Por vencer»", async () => {
    const r = await launch({ contactIds: [ids.beto], source: "manual", triggeredBy: USER });
    expect(r.enqueued).toBe(1);
    expect((await remindersOf(ORG, ids.beto))[0]).toMatchObject({ status: "soon" });
  });

  it("el Panel marca a los ya recordados como frenados y los manda al final de la lista", async () => {
    const clients = await visits.loadCycleClients(ORG, { timezone: TZ, before: new Date(NOW.getTime() + DAY), now: NOW });
    const dto = insights.computeRepurchase(clients, "2026-06-20", undefined, Number.POSITIVE_INFINITY);
    const out = await rem.annotateReminders(ORG, dto, { timezone: TZ, asOf: "2026-06-20", now: NOW });
    expect(out.remind).toMatchObject({ engine: true, flowId: null, flowName: null, autoEnabled: false, cooldownDays: 14, remindable: true });
    const byId = new Map(out.reminders.list.map((c) => [c.id, c]));
    expect(byId.get(ids.ana!)?.reminder).toMatchObject({ channel: "engine", holding: true });
    expect(out.reminders.list.length).toBeLessThanOrEqual(5);
    // Ningún frenado va antes que alguien a quien todavía hay que escribirle.
    const holdings = out.reminders.list.map((c) => c.reminder?.holding === true);
    expect(holdings).toEqual([...holdings].sort((a, b) => Number(a) - Number(b)));
    // Un rango pasado no permite recordar.
    const past = await rem.annotateReminders(ORG, dto, { timezone: TZ, asOf: "2026-06-10", now: NOW });
    expect(past.remind?.remindable).toBe(false);
  });

  it("«Recordar» con flujo elegido sale por el motor; con ajustes guardados el Panel muestra su nombre", async () => {
    await rem.saveRepurchaseSettings(ORG, { autoEnabled: false, flowId, cooldownDays: 14, includeSoon: false, sendHour: 10 });
    const clients = await visits.loadCycleClients(ORG, { timezone: TZ, before: new Date(NOW.getTime() + DAY), now: NOW });
    const dto = insights.computeRepurchase(clients, "2026-06-20", undefined, Number.POSITIVE_INFINITY);
    const out = await rem.annotateReminders(ORG, dto, { timezone: TZ, asOf: "2026-06-20", now: NOW });
    expect(out.remind).toMatchObject({ flowId, flowName: expect.stringContaining("Recordatorio") });
    const r = await rem.remindContact({ organizationId: ORG, contactId: ids.dana!, userId: USER, now: NOW });
    expect(r).toEqual({ channel: "none", reason: "opted_out" }); // la baja manda también por esta vía
  });

  it("los ajustes exigen un flujo manual y existente", async () => {
    await expect(rem.saveRepurchaseSettings(ORG, { autoEnabled: false, flowId: "nope", cooldownDays: 14, includeSoon: false, sendHour: 10 })).rejects.toMatchObject({ code: "not_found" });
    const f = await flows.createFlow(ORG, schemas.flowCreateSchema.parse({ name: `Cumple ${uid}`, triggerType: "birthday" }));
    await expect(rem.saveRepurchaseSettings(ORG, { autoEnabled: false, flowId: f.id, cooldownDays: 14, includeSoon: false, sendHour: 10 })).rejects.toMatchObject({ code: "not_manual_flow" });
  });

  it("sin flujo: «Recordar» abre WhatsApp pero validado y REGISTRADO; sin celular no hay enlace", async () => {
    const ok = await rem.remindContact({ organizationId: ORG2, contactId: ids.Hugo!, userId: USER, now: NOW });
    expect(ok.channel).toBe("wa_link");
    if (ok.channel === "wa_link") {
      expect(ok.url).toContain("https://wa.me/51999000111?text=");
      expect(decodeURIComponent(ok.url)).toContain("12 días");
    }
    const [row] = await remindersOf(ORG2, ids.Hugo);
    expect(row).toMatchObject({ channel: "wa_link", outcome: "opened", origin: "manual", flowId: null, userId: USER, daysSince: 12 });
    // La segunda vez, el servidor la frena (antes era un enlace ciego que se podía abrir mil veces).
    expect(await rem.remindContact({ organizationId: ORG2, contactId: ids.Hugo!, userId: USER, now: NOW })).toEqual({ channel: "none", reason: "same_episode" });
    expect(await remindersOf(ORG2, ids.Hugo)).toHaveLength(1);
    // Sin celular válido: no hay enlace y no queda registro.
    expect(await rem.remindContact({ organizationId: ORG2, contactId: ids.Ines!, userId: USER, now: NOW })).toEqual({ channel: "none", reason: "no_phone" });
    expect(await remindersOf(ORG2, ids.Ines)).toHaveLength(0);
  });

  it("aislamiento: un cliente de otra organización no se puede recordar y no deja registro", async () => {
    const r = await rem.remindContact({ organizationId: ORG2, contactId: ids.ana!, userId: USER, now: NOW });
    expect(r).toEqual({ channel: "none", reason: "not_listed" });
    expect(await remindersOf(ORG2, ids.ana)).toHaveLength(0);
  });

  it("el motor frena lo ya encolado (una baja posterior) y fuera de las 24 h la plantilla sí sale", async () => {
    // Hilda le toca y tiene chat, pero su último mensaje fue hace 3 días: fuera de la ventana solo sale una plantilla.
    ids.hilda = await mkClient(ORG, "Hilda", 12, { inbound: new Date(Date.now() - 3 * DAY) });
    expect((await launch({ contactIds: [ids.hilda], source: "manual", triggeredBy: USER })).enqueued).toBe(1);
    // Beto ya estaba en cola y pide la baja ANTES de que el motor procese su tarea.
    await db.update(schema.contact).set({ optedOutAt: new Date(), optOutSource: "manual" } as never).where(eq(schema.contact.id, ids.beto!));
    sent.length = 0;
    await drain();
    expect(sent.some((t) => t.includes("Hola Fabio"))).toBe(true);
    expect(sent.some((t) => t.includes("Hola Hilda"))).toBe(true);
    expect(sent.some((t) => t.includes("Hola Beto"))).toBe(false);
    const l = schema.automationExecutionLog;
    const logs = await db.select({ contactId: l.contactId, status: l.status }).from(l).where(eq(l.flowId, flowId));
    expect(logs.find((x) => x.contactId === ids.beto)?.status).toBe("skipped_opt_out");
  });

  const later = () => new Date(Date.now() + 5 * 60_000); // pasado el margen del encolado
  const reconcile = async (org = ORG) => (await import("@/server/business/repurchase-reconcile")).reconcileRepurchaseReminders(org, later());
  const conversationsOf = (contactId: string) =>
    db.select().from(schema.conversation).where(eq(schema.conversation.contactId, contactId));

  it("a quien no tiene chat se le abre con su número (agente apagado) y le llega la plantilla", async () => {
    ids.ivan = await mkClient(ORG, "Ivan", 12, { chat: false });
    expect((await launch({ contactIds: [ids.ivan], source: "manual", triggeredBy: USER })).enqueued).toBe(1);
    const [run] = await db.select().from(schema.automationRun).where(eq(schema.automationRun.contactId, ids.ivan!));
    expect(run!.context).toMatchObject({ source: "repurchase", openChat: true });
    sent.length = 0;
    await drain();
    expect(sent.filter((t) => t.includes("Hola Ivan"))).toHaveLength(1);
    const chats = await conversationsOf(ids.ivan!);
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({ channel: "whatsapp", aiEnabled: false, isTest: false });
  });

  it("si el flujo envía texto libre más adelante, no abre chat y «Recordar» ofrece WhatsApp", async () => {
    ids.juan = await mkClient(ORG, "Juan", 12, { chat: false, phone: "51999000333" });
    const step = await flows.createStep(ORG, flowId, schemas.stepCreateSchema.parse({ stepType: "send_whatsapp", config: { content: "¿Te anotamos?" }, positionY: 200 }));
    try {
      const r = await launch({ contactIds: [ids.juan], source: "manual", triggeredBy: USER });
      expect(r.skipped).toEqual([{ contactId: ids.juan, reason: "no_chat" }]);
      expect(await remindersOf(ORG, ids.juan)).toHaveLength(0);
      const one = await rem.remindContact({ organizationId: ORG, contactId: ids.juan!, userId: USER, now: NOW });
      expect(one).toMatchObject({ channel: "wa_link", note: expect.any(String) });
      expect((await remindersOf(ORG, ids.juan))[0]).toMatchObject({ channel: "wa_link", outcome: "opened", flowId: null });
      expect(await conversationsOf(ids.juan!)).toHaveLength(0);
    } finally {
      await flows.deleteStep(ORG, flowId, step.id);
    }
  });

  it("un envío que no salió queda `failed`, se vuelve a reclamar con otra llave y no se duplica", async () => {
    ids.kira = await mkClient(ORG, "Kira", 12);
    expect((await launch({ contactIds: [ids.kira], source: "manual", triggeredBy: USER })).enqueued).toBe(1);
    // Meta retira la aprobación antes de que el motor procese la tarea, con el chat fuera de la ventana: no sale.
    await db.update(schema.template).set({ status: "rejected" }).where(eq(schema.template.id, TEMPLATE));
    await db.update(schema.conversation).set({ lastInboundAt: new Date(Date.now() - 3 * DAY) }).where(eq(schema.conversation.contactId, ids.kira!));
    sent.length = 0;
    await drain();
    await db.update(schema.template).set({ status: "approved" }).where(eq(schema.template.id, TEMPLATE));
    expect(sent.some((t) => t.includes("Hola Kira"))).toBe(false);

    await reconcile();
    expect((await remindersOf(ORG, ids.kira))[0]!.outcome).toBe("failed");

    // Dos reclamos a la vez sobre el mismo fallido: solo uno gana. Sobre uno que no está fallido, ninguno.
    const [row] = await remindersOf(ORG, ids.kira);
    const { id: _id, createdAt: _createdAt, ...fields } = row!;
    const claim = () => rem.dbReminderDeps.claim({ ...fields, outcome: "queued" } as never);
    expect((await Promise.all([claim(), claim()])).sort()).toEqual([false, true]);
    expect(await claim()).toBe(false);
    await db.update(schema.repurchaseReminder).set({ outcome: "failed" }).where(eq(schema.repurchaseReminder.id, row!.id));

    expect((await launch({ contactIds: [ids.kira], source: "manual", triggeredBy: USER })).enqueued).toBe(1);
    const runs = await db.select().from(schema.automationRun).where(eq(schema.automationRun.contactId, ids.kira!));
    expect(runs.map((r) => r.dedupeKey).sort()).toEqual([`repurchase:${lastVisitOf(12)}`, `repurchase:${lastVisitOf(12)}:2`]);
    expect(await remindersOf(ORG, ids.kira)).toHaveLength(1);
    await drain();
    expect(sent.filter((t) => t.includes("Hola Kira"))).toHaveLength(1);
    await reconcile();
    expect((await remindersOf(ORG, ids.kira))[0]!.outcome).toBe("sent");
    expect((await launch({ contactIds: [ids.kira], source: "manual", triggeredBy: USER })).skipped).toEqual([{ contactId: ids.kira, reason: "same_episode" }]);
  });

  it("si WhatsApp rechaza la entrega, el registro pasa a `failed` y avisa una vez; otra organización no lo toca", async () => {
    const kiraRow = async () => (await remindersOf(ORG, ids.kira))[0]!;
    await db.update(schema.message).set({ status: "failed" }).where(eq(schema.message.id, messageIds.at(-1)!));
    await reconcile(ORG2);
    expect((await kiraRow()).outcome).toBe("sent");

    const notices = () => db.select().from(schema.notifications).where(eq(schema.notifications.organizationId, ORG));
    const before = (await notices()).length;
    await reconcile();
    expect((await kiraRow()).outcome).toBe("failed");
    await reconcile();
    expect((await notices()).length).toBe(before + 1);
  });

  it("los ajustes rechazan un flujo que no abre con una plantilla aprobada", async () => {
    const f = await flows.createFlow(ORG, schemas.flowCreateSchema.parse({ name: `Texto ${uid}`, triggerType: "manual" }));
    await flows.createStep(ORG, f.id, schemas.stepCreateSchema.parse({ stepType: "send_whatsapp", config: { content: "Hola" }, positionY: 0 }));
    await expect(rem.saveRepurchaseSettings(ORG, { autoEnabled: false, flowId: f.id, cooldownDays: 14, includeSoon: false, sendHour: 10 })).rejects.toMatchObject({ code: "template_required", status: 422 });
  });

  it("el barrido automático respeta «apagado», la hora y una pasada por día", async () => {
    // Apagado: no hace nada.
    expect((await rem.runAutoRepurchase(ORG, NOW)).status).toBe("off");
    await rem.saveRepurchaseSettings(ORG, { autoEnabled: true, flowId, cooldownDays: 14, includeSoon: true, sendHour: 11 });
    // Son las 10:00 en Lima y la hora elegida es la 11.
    expect((await rem.runAutoRepurchase(ORG, NOW)).status).toBe("before_hour");
    const late = new Date(NOW.getTime() + 2 * 3_600_000); // 12:00 Lima
    const first = await rem.runAutoRepurchase(ORG, late);
    expect(first.status).toBe("launched");
    expect((await rem.runAutoRepurchase(ORG, late)).status).toBe("already_ran");
  });

  it("el automático no pierde el día si el flujo está apagado: libera el día y el siguiente barrido lo reintenta", async () => {
    const day2 = new Date(NOW.getTime() + 26 * 3_600_000); // otro día, ya pasada la hora elegida
    await db.update(schema.automationFlow).set({ active: false } as never).where(eq(schema.automationFlow.id, flowId));
    const r = await rem.runAutoRepurchase(ORG, day2);
    expect(r).toEqual({ status: "not_fired", reason: "flow_inactive" });
    // Con el flujo apagado el día quedó libre: otra pasada vuelve a intentarlo (no «already_ran»).
    expect((await rem.runAutoRepurchase(ORG, day2)).status).toBe("not_fired");
    await db.update(schema.automationFlow).set({ active: true } as never).where(eq(schema.automationFlow.id, flowId));
    expect((await rem.runAutoRepurchase(ORG, day2)).status).toBe("launched");
    expect((await rem.runAutoRepurchase(ORG, day2)).status).toBe("already_ran");
  });
});
