import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Los envíos que no salían en BROTHERS, contra PostgreSQL REAL (`pnpm test:db`). Crea su propia organización y la borra.
 *
 * - El barrido de cumpleaños evalúa también a quien no tiene chat y lo deja «omitido» con su motivo (una línea por
 *   disparo): sin consentimiento registrado, baja, sin número… Un contacto del Laboratorio ni se evalúa. Repetirlo no
 *   duplica nada.
 * - Consentimiento: con la opción encendida, a quien tiene registrado «Aceptó recibir WhatsApp» se le abre el chat (sin
 *   lead, sin etapa, agente apagado) y recibe la plantilla aprobada. Sin ese registro, ni la opción ni una ejecución con
 *   `openChat` colada en la cola abren un chat ni envían nada; tampoco crean lead, mueven etapa ni arrancan otros flujos.
 * - La opción se enciende y apaga por flujo, guarda desde cuándo, y solo existe en cumpleaños.
 * - Combo Fresh: quien ya recibió el flujo por el anuncio no lo recibe otra vez por la campaña.
 * - Rescate: `{{descuento}}` vacío se detecta antes de enviar; con el % de Caja, no.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("alcance de las automatizaciones (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let triggers: typeof import("@/server/automation/triggers");
  let store: (typeof import("@/server/automation/trigger-store"))["dbTriggerStore"];
  let engine: typeof import("@/server/automation/engine");
  let worker: typeof import("@/server/automation/worker");
  let flows: typeof import("@/server/automation/flows");
  let variableCheck: typeof import("@/server/automation/variable-check");
  let rescueSettings: typeof import("@/server/business/birthday-rescue-settings");
  let lib: typeof import("@/lib/automation");
  let reach: typeof import("@/lib/automation-reach");

  const tag = Date.now().toString(36);
  const org = `org_reach_${tag}`;
  const other = `org_reach2_${tag}`;
  let seq = 0;
  const id = (p: string) => `${p}_r${tag}${seq++}`;
  const ct = (k: string) => `ct_r${k}${tag}`;
  const tplDia = `tpl_rdia${tag}`;
  const tplRescate = `tpl_rres${tag}`;
  const flowDia = `aut_rdia${tag}`;
  const flowLead = `aut_rlead${tag}`;
  const flowStage = `aut_rstage${tag}`;
  const flowCombo = `aut_rcombo${tag}`;
  const flowRescate = `aut_rres${tag}`;
  // 1/12/2026 a las 08:00 de Lima: el saludo del día sale a las 10:00 (15:00 UTC).
  const NOW = new Date("2026-12-01T13:00:00Z");
  const prevFlag = process.env.AUTOMATIONS;

  async function contact(k: string, over: Record<string, unknown> = {}, organizationId = org) {
    await db.insert(schema.contact).values({
      id: ct(k),
      organizationId,
      name: k,
      waIdentity: `51900${seq++}${tag}`,
      phone: "51926044077",
      birthdayDay: 1,
      birthdayMonth: 12,
      ...over,
    });
  }
  async function flow(fid: string, triggerType: string, steps: { stepType: string; config: unknown }[], over: Record<string, unknown> = {}) {
    await db.insert(schema.automationFlow).values({
      id: fid,
      organizationId: org,
      name: fid,
      triggerType: triggerType as never,
      active: true,
      ...over,
    });
    let y = 0;
    for (const s of steps) {
      await db.insert(schema.automationStep).values({ id: id("stp"), organizationId: org, flowId: fid, stepType: s.stepType as never, config: s.config, positionY: (y += 100) });
    }
  }
  const runsOf = (flowId: string) => db.select().from(schema.automationRun).where(eq(schema.automationRun.flowId, flowId));
  const skipsOf = (flowId: string) =>
    db
      .select()
      .from(schema.automationExecutionLog)
      .where(and(eq(schema.automationExecutionLog.flowId, flowId), eq(schema.automationExecutionLog.status, "skipped")));

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    ({ eq, and } = await import("drizzle-orm"));
    const dbLib = await import("@/lib/db");
    db = dbLib.getDb();
    schema = dbLib.schema;
    triggers = await import("@/server/automation/triggers");
    ({ dbTriggerStore: store } = await import("@/server/automation/trigger-store"));
    engine = await import("@/server/automation/engine");
    worker = await import("@/server/automation/worker");
    flows = await import("@/server/automation/flows");
    variableCheck = await import("@/server/automation/variable-check");
    rescueSettings = await import("@/server/business/birthday-rescue-settings");
    lib = await import("@/lib/automation");
    reach = await import("@/lib/automation-reach");

    for (const o of [org, other]) {
      await db.insert(schema.organization).values({ id: o, name: `Reach ${o}`, slug: `reach-${o.slice(-12)}-${o.length}` });
      await db.insert(schema.calendarSettings).values({ id: id("cal"), organizationId: o, weeklyHours: {}, timezone: "America/Lima" } as never);
    }
    await db.insert(schema.template).values([
      { id: tplDia, organizationId: org, name: "cumpleanos_dia_brothers", language: "es", category: "MARKETING", body: "¡Feliz cumpleaños {{1}}!", status: "approved" },
      { id: tplRescate, organizationId: org, name: "rescate_cumpleanos", language: "es", category: "MARKETING", body: "¡Hola {{1}}! … tienes un {{2}}% de descuento", status: "approved" },
    ]);

    // La opción se activó el 30/11 (antes de la hora del saludo).
    await flow(flowDia, "birthday", [{ stepType: "send_whatsapp", config: { templateId: tplDia, variables: ["{{name}}"] } }], {
      triggerConfig: { hour: 10, daysOffset: 0 },
      reachWithoutChatSince: new Date("2026-11-30T12:00:00Z"),
    });
    // Flujos que NO deben arrancar al abrir un chat para el saludo.
    await flow(flowLead, "lead_created", [{ stepType: "send_whatsapp", config: { content: "Bienvenido" } }]);
    await flow(flowStage, "stage_changed", [{ stepType: "send_whatsapp", config: { content: "Avanzaste" } }]);

    await contact("alejandro"); // sin chat, con número, sin consentimiento
    await contact("acepto", { whatsappConsentAt: new Date("2026-11-15T12:00:00Z"), whatsappConsentSource: "presencial" }); // sin chat, aceptó
    await contact("conchat");
    await db.insert(schema.conversation).values({ id: id("cv"), organizationId: org, contactId: ct("conchat"), lastInboundAt: new Date("2026-11-20T12:00:00Z") });
    await contact("baja", { optedOutAt: new Date("2026-10-01T00:00:00Z") });
    await contact("sinnumero", { phone: null, waIdentity: `bsuid:${tag}` });
    await contact("lab");
    await db.insert(schema.conversation).values({ id: id("cv"), organizationId: org, contactId: ct("lab"), isTest: true });
    await contact("ajeno", {}, other); // otra organización: jamás se toca
  }, 60_000);

  afterAll(async () => {
    if (prevFlag === undefined) delete process.env.AUTOMATIONS;
    else process.env.AUTOMATIONS = prevFlag;
    if (!db) return;
    for (const o of [org, other]) await db.delete(schema.organization).where(eq(schema.organization.id, o));
  });

  it("el barrido evalúa a TODOS los cumpleañeros: encola a quien tiene chat o aceptó, y omite con motivo al resto (sin consentimiento, baja, sin número)", async () => {
    const run = await triggers.runBirthdayTrigger(NOW, store);
    const runs = await runsOf(flowDia);
    const byId = Object.fromEntries(runs.map((r) => [r.contactId, r]));
    // Con chat: normal. Sin chat pero con «Aceptó recibir WhatsApp»: la ejecución lleva `openChat`.
    expect(Object.keys(byId).sort()).toEqual([ct("acepto"), ct("conchat")].sort());
    expect(runs.every((r) => r.dedupeKey === "birthday:2026")).toBe(true);
    expect(byId[ct("conchat")]!.context).toEqual({});
    expect(byId[ct("acepto")]!.context).toEqual({ openChat: true });

    const queue = await db.select().from(schema.automationQueue).where(eq(schema.automationQueue.flowId, flowDia));
    expect(queue.every((q) => q.scheduledFor.toISOString() === "2026-12-01T15:00:00.000Z")).toBe(true);

    const skips = await skipsOf(flowDia);
    const byContact = Object.fromEntries(skips.map((s) => [s.contactId, (s.metadata as { reason: string }).reason]));
    expect(byContact).toEqual({ [ct("alejandro")]: "no_consent", [ct("baja")]: "opted_out", [ct("sinnumero")]: "no_phone" });
    expect((skips[0]!.metadata as { reasonText: string }).reasonText).toMatch(/[a-z]/);
    // El contacto del Laboratorio ni se evalúa; el de otra organización tampoco.
    expect(run.skipped).toBe(3);
    expect(runs.some((r) => r.contactId === ct("lab") || r.contactId === ct("ajeno"))).toBe(false);
  });

  it("repetir el barrido (cada 30 min o al reiniciar) no duplica ejecuciones ni omisiones", async () => {
    await triggers.runBirthdayTrigger(new Date(NOW.getTime() + 30 * 60_000), store);
    await triggers.runBirthdayTrigger(new Date(NOW.getTime() + 6 * 3_600_000), store);
    expect(await runsOf(flowDia)).toHaveLength(2);
    expect(await skipsOf(flowDia)).toHaveLength(3);
  });

  it("SIN consentimiento: aunque una ejecución con openChat llegara a la cola, el motor no abre el chat ni envía nada", async () => {
    expect(
      await store.enqueueFirstStep({
        organizationId: org,
        flowId: flowDia,
        contactId: ct("alejandro"),
        scheduledFor: new Date("2026-12-01T15:00:00Z"),
        dedupeKey: "birthday:2026",
        context: { openChat: true },
      })
    ).toBe(true);
    const [row] = await db
      .select()
      .from(schema.automationQueue)
      .where(and(eq(schema.automationQueue.flowId, flowDia), eq(schema.automationQueue.contactId, ct("alejandro"))));
    const sent: unknown[] = [];
    const deps = {
      ...worker.defaultDeps(),
      now: () => new Date("2026-12-01T15:00:05Z"),
      // Envío simulado: nada sale a Meta (y aquí no debe ni llamarse).
      sendTemplate: async (input: unknown) => {
        sent.push(input);
        return { messageId: id("msg") };
      },
    };
    await engine.processRow({ ...row!, attempts: 1 } as never, deps);
    expect(sent).toEqual([]);
    expect(await db.select().from(schema.conversation).where(eq(schema.conversation.contactId, ct("alejandro")))).toHaveLength(0);
    expect(await db.select().from(schema.lead).where(eq(schema.lead.contactId, ct("alejandro")))).toHaveLength(0);
    expect(await db.select().from(schema.leadStageEvent).where(eq(schema.leadStageEvent.organizationId, org))).toHaveLength(0);
    expect(await runsOf(flowLead)).toHaveLength(0);
    expect(await runsOf(flowStage)).toHaveLength(0);
    const [log] = await db
      .select()
      .from(schema.automationExecutionLog)
      .where(and(eq(schema.automationExecutionLog.queueId, row!.id), eq(schema.automationExecutionLog.status, "failed")));
    expect((log!.metadata as { error: string }).error).toBe("no_conversation");
  });

  it("con consentimiento: el motor abre el chat (sin lead, sin etapa, agente apagado) y envía la plantilla aprobada", async () => {
    const [row] = await db
      .select()
      .from(schema.automationQueue)
      .where(and(eq(schema.automationQueue.flowId, flowDia), eq(schema.automationQueue.contactId, ct("acepto"))));
    const sent: { templateId?: string }[] = [];
    const deps = {
      ...worker.defaultDeps(),
      now: () => new Date("2026-12-01T15:00:05Z"),
      // Envío simulado: nada sale a Meta.
      sendTemplate: async (input: { templateId?: string }) => {
        sent.push(input);
        return { messageId: id("msg") };
      },
    };
    await engine.processRow({ ...row!, attempts: 1 } as never, deps as never);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.templateId).toBe(tplDia);
    const convs = await db.select().from(schema.conversation).where(eq(schema.conversation.contactId, ct("acepto")));
    expect(convs).toHaveLength(1);
    expect(convs[0]!.aiEnabled).toBe(false);
    expect(await db.select().from(schema.lead).where(eq(schema.lead.contactId, ct("acepto")))).toHaveLength(0);
    expect(await runsOf(flowLead)).toHaveLength(0);
    expect(await runsOf(flowStage)).toHaveLength(0);
    const [ok] = await db
      .select()
      .from(schema.automationExecutionLog)
      .where(and(eq(schema.automationExecutionLog.queueId, row!.id), eq(schema.automationExecutionLog.status, "success")));
    expect((ok!.metadata as { openedChat?: boolean }).openedChat).toBe(true);
  });

  it("«También a clientes sin chat»: se enciende y apaga por flujo, guarda desde cuándo y solo existe en cumpleaños", async () => {
    const off = id("aut");
    await flow(off, "birthday", [{ stepType: "send_whatsapp", config: { templateId: tplDia, variables: ["{{name}}"] } }], { active: false });
    const before = Date.now();
    const on = await flows.updateFlow(org, off, { reachWithoutChat: true });
    const since = on.reachWithoutChatSince as Date;
    expect(since.getTime()).toBeGreaterThanOrEqual(before - 1000);
    // Volver a encenderla conserva la hora original (no «reinicia» el corte de atrasados).
    const again = await flows.updateFlow(org, off, { reachWithoutChat: true });
    expect((again.reachWithoutChatSince as Date).getTime()).toBe(since.getTime());
    expect((await flows.updateFlow(org, off, { reachWithoutChat: false })).reachWithoutChatSince).toBeNull();
    expect(await flows.updateFlow(org, flowLead, { reachWithoutChat: true }).catch((e) => e)).toMatchObject({ code: "not_birthday_flow", status: 422 });
    // Otro negocio no puede tocarla.
    expect(await flows.updateFlow(other, off, { reachWithoutChat: true }).catch((e) => e)).toMatchObject({ status: 404 });
  });

  it("activarla HOY después de las 10:00 no manda el saludo de hoy a quien no tiene chat", async () => {
    const late = id("aut");
    await flow(late, "birthday", [{ stepType: "send_whatsapp", config: { templateId: tplDia, variables: ["{{name}}"] } }], {
      triggerConfig: { hour: 10, daysOffset: 0 },
      reachWithoutChatSince: new Date("2026-12-01T20:00:00Z"), // 15:00 Lima
    });
    await contact("tarde");
    await triggers.runBirthdayTrigger(new Date("2026-12-01T20:30:00Z"), store);
    const runs = await runsOf(late);
    expect(runs.some((r) => r.contactId === ct("tarde"))).toBe(false);
    const skip = (await skipsOf(late)).find((s) => s.contactId === ct("tarde"));
    // Sin consentimiento registrado, ese motivo va antes (el corte de atrasados se prueba sin base de datos).
    expect((skip!.metadata as { reason: string }).reason).toBe("no_consent");
  });

  it("una omisión se guarda una vez por disparo y conserva el ÚLTIMO motivo", async () => {
    const base = { organizationId: org, flowId: flowDia, contactId: ct("sinnumero"), skipKey: "birthday:2026" };
    await store.logSkip!({ ...base, reason: "no_chat" });
    await store.logSkip!({ ...base, reason: "no_phone" });
    const rows = (await skipsOf(flowDia)).filter((s) => s.contactId === ct("sinnumero"));
    expect(rows).toHaveLength(1);
    expect((rows[0]!.metadata as { reason: string }).reason).toBe("no_phone");
  });

  it("Combo Fresh: quien ya recibió el flujo por el ANUNCIO no lo recibe otra vez por la CAMPAÑA (caso SDG)", async () => {
    await flow(flowCombo, "ad_referral", [
      { stepType: "delay", config: { amount: 5, unit: "seconds" } },
      { stepType: "send_whatsapp", config: { content: "¡Combo Fresh!" } },
    ], { triggerConfig: { campaignId: "120251689665420564" } });
    await contact("sdg");
    await db.insert(schema.conversation).values({ id: id("cv"), organizationId: org, contactId: ct("sdg"), lastInboundAt: new Date() });
    // 14:09: arrancó «por anuncio».
    expect(
      await store.enqueueFirstStep({ organizationId: org, flowId: flowCombo, contactId: ct("sdg"), scheduledFor: new Date(), dedupeKey: "ad_referral:ad_1" })
    ).toBe(true);
    // 18:44: la re-evaluación «por campaña» ya no lo repite.
    const keys = lib.adReferralEquivalentKeys({ adId: "ad_1", adsetId: "set_1", campaignId: "120251689665420564" });
    expect(
      await store.enqueueFirstStep({
        organizationId: org,
        flowId: flowCombo,
        contactId: ct("sdg"),
        scheduledFor: new Date(),
        dedupeKey: "ad_referral:campaign:120251689665420564",
        equivalentKeys: keys,
      })
    ).toBe(false);
    expect((await runsOf(flowCombo)).filter((r) => r.contactId === ct("sdg"))).toHaveLength(1);

    // El plan del flujo, leído de la base: espera 5 s y luego texto libre.
    const plan = await store.sendPlan!(org, flowCombo);
    expect(plan.first).toMatchObject({ kind: "text", delayMs: 5_000 });
    const at = new Date("2026-11-25T23:44:00Z");
    expect(reach.firstSendFitsWindow(plan, new Date(at.getTime() - 25.4 * 3_600_000), at)).toBe(false);
  });

  it("Rescate: {{descuento}} vacío se detecta antes de enviar; con el % de cumpleaños de Caja, no", async () => {
    await flow(flowRescate, "manual", [{ stepType: "send_whatsapp", config: { templateId: tplRescate, variables: ["{{name}}", "{{descuento}}"] } }]);
    // Sin descuento de cumpleaños configurado: no hay %.
    expect(await rescueSettings.birthdayPercent(org)).toBeNull();
    const render = (percent: number | null) => (raw: string) =>
      lib.renderVars(raw, { name: "jaquien", birthday: { benefit: "x", monthEnd: "30 de noviembre", daysLeft: 0, birthday: null, birthdayPassed: true, percent } });
    const gaps = await variableCheck.flowTemplateGaps(org, flowRescate, render(null));
    expect(gaps).toEqual([{ stepId: expect.any(String), templateId: tplRescate, templateName: "rescate_cumpleanos", gaps: [{ position: 2, source: "{{descuento}}" }] }]);

    await db.insert(schema.loyaltySettings).values({ id: id("lgs"), organizationId: org, birthdayEnabled: true, birthdayPercentage: 15 });
    const pct = await rescueSettings.birthdayPercent(org);
    expect(pct).toBe(15);
    expect(await variableCheck.flowTemplateGaps(org, flowRescate, render(pct))).toEqual([]);
    // Otro negocio no ve el % de este.
    expect(await rescueSettings.birthdayPercent(other)).toBeNull();
  });
});
