import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Recordatorios del Ciclo de recompra contra PostgreSQL REAL (`pnpm test:db`) y con el motor de verdad: el flujo manual
 * se encola, la cola se procesa y el mensaje sale con las variables del ciclo. Comprueba el registro, el freno por
 * ausencia, la baja, el respaldo con enlace registrado y el aislamiento por organización. Crea sus organizaciones y las borra.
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
  const ids: Record<string, string> = {};

  const dayOf = (agoDays: number) => new Date(NOW.getTime() - agoDays * DAY).toISOString().slice(0, 10);
  const lastVisitOf = (agoDays: number) => dayOf(agoDays);

  /** Un cliente con 6 visitas cada 10 días; la última hace `lastAgo` días. */
  async function mkClient(org: string, name: string, lastAgo: number, o: { chat?: boolean; optedOut?: boolean; phone?: string | null; inbound?: Date } = {}) {
    const n = seq++;
    const id = `ct_rr${uid}${n}`;
    await db.insert(schema.contact).values({
      id,
      organizationId: org,
      name,
      waIdentity: `rr-${uid}${n}`,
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
  const deps = () =>
    ({
      ...worker.defaultDeps(),
      sendText: vi.fn(async (i: { text: string }) => (sent.push(i.text), { messageId: "msg_fake" })),
      sendTemplate: vi.fn(async () => ({ messageId: "msg_fake" })),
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
    const flow = await flows.createFlow(ORG, schemas.flowCreateSchema.parse({ name: `Recordatorio ${uid}`, triggerType: "manual" }));
    await flows.createStep(
      ORG,
      flow.id,
      schemas.stepCreateSchema.parse({
        stepType: "send_whatsapp",
        config: { content: "Hola {{nombre}}, hace {{dias_sin_venir}} días que no te vemos (sueles volver cada {{ciclo}}). Tu última visita: {{ultima_visita}}." },
        positionY: 0,
      })
    );
    await flows.updateFlow(ORG, flow.id, { active: true });
    flowId = flow.id;

    ids.ana = await mkClient(ORG, "Ana", 12); // ya le toca (ciclo 10)
    ids.beto = await mkClient(ORG, "Beto", 9); // por vencer
    ids.carla = await mkClient(ORG, "Carla", 30); // perdida
    ids.dana = await mkClient(ORG, "Dana", 12, { optedOut: true }); // baja
    ids.elsa = await mkClient(ORG, "Elsa", 12, { chat: false }); // sin chat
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

  it("baja, sin chat, enfriamiento y perdidos: no se envía y no queda registro", async () => {
    const r = await launch({ contactIds: [ids.dana, ids.elsa, ids.gina, ids.carla], source: "manual", triggeredBy: USER });
    expect(r.enqueued).toBe(0);
    expect(Object.fromEntries(r.skipped.map((s) => [s.contactId, s.reason]))).toEqual({
      [ids.dana!]: "opted_out",
      [ids.elsa!]: "no_chat",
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

  it("el motor frena lo ya encolado: una baja posterior y una ventana de 24 h cerrada no envían", async () => {
    // Hilda le toca y tiene chat, pero su último mensaje fue hace 3 días: fuera de la ventana de 24 h un texto no puede salir.
    ids.hilda = await mkClient(ORG, "Hilda", 12, { inbound: new Date(Date.now() - 3 * DAY) });
    expect((await launch({ contactIds: [ids.hilda], source: "manual", triggeredBy: USER })).enqueued).toBe(1);
    // Beto ya estaba en cola y pide la baja ANTES de que el motor procese su tarea.
    await db.update(schema.contact).set({ optedOutAt: new Date(), optOutSource: "manual" } as never).where(eq(schema.contact.id, ids.beto!));
    sent.length = 0;
    await drain();
    expect(sent.some((t) => t.includes("Hola Fabio"))).toBe(true);
    expect(sent.some((t) => t.includes("Hola Beto") || t.includes("Hola Hilda"))).toBe(false);
    const l = schema.automationExecutionLog;
    const logs = await db.select({ contactId: l.contactId, status: l.status }).from(l).where(eq(l.flowId, flowId));
    expect(logs.find((x) => x.contactId === ids.beto)?.status).toBe("skipped_opt_out");
    expect(logs.find((x) => x.contactId === ids.hilda)?.status).toBe("failed");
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
