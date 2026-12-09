import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Paso 3, contra PostgreSQL REAL (`pnpm test:db`): el disparador «Premio canjeado» (Caja, a mano, anulación y reconciliación),
 * el aviso de «Premio por vencer» en la zona del negocio y el límite de automatizaciones encendidas por plan. Cada prueba crea
 * su propia organización (programa con premio en el sello 2, vigencia de 5 días) y las borra al terminar.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("Paso 3: canje, vencimiento y límite de plan (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: typeof import("drizzle-orm").eq;
  let flows: typeof import("@/server/automation/flows");
  let engine: typeof import("@/server/automation/engine");
  let worker: typeof import("@/server/automation/worker");
  let schemas: typeof import("@/lib/automation-schemas");
  let sales: typeof import("@/server/business/sales-service");
  let loyalty: typeof import("@/server/loyalty/actions");
  let reconcile: typeof import("@/server/automation/loyalty-reconcile");
  let expiry: typeof import("@/server/automation/expiry-reminders");
  let saleInputSchema: (typeof import("@/lib/salon/schemas"))["saleInputSchema"];

  const uid = Date.now().toString(36);
  const orgLima = `org_s3a${uid}`;
  const orgAkl = `org_s3b${uid}`;
  const orgPlan = `org_s3c${uid}`;
  const planId = `plan_s3${uid}`;
  const servicio = (org: string) => `srv_${org}`;
  let seq = 0;

  async function mkContact(org = orgLima, name = "Cliente S3") {
    const n = seq++;
    const contactId = `ct_s3${uid}${n}`;
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name, waIdentity: `s3-${uid}${n}` });
    await db.insert(schema.conversation).values({ id: `cv_s3${uid}${n}`, organizationId: org, contactId, lastInboundAt: new Date() });
    return contactId;
  }
  async function mkFlow(org: string, triggerType: string, triggerConfig: Record<string, unknown> | null = null) {
    const flow = await flows.createFlow(org, schemas.flowCreateSchema.parse({ name: `S3 ${uid}${seq++}`, triggerType, triggerConfig }));
    // Un `delay` primero: tras procesarlo, el mensaje queda PENDIENTE en el futuro (lo que debe cancelarse).
    const specs = [
      { stepType: "delay", config: { amount: 1, unit: "hours" } },
      { stepType: "send_whatsapp", config: { content: "Hola {{name}}: {{premio}}" } },
    ];
    for (const [i, s] of specs.entries()) await flows.createStep(org, flow.id, schemas.stepCreateSchema.parse({ ...s, positionY: i * 100 }));
    await flows.updateFlow(org, flow.id, { active: true });
    return flow.id;
  }
  const runsOf = (flowId: string, contactId: string) =>
    db.select().from(schema.automationRun).where(eq(schema.automationRun.flowId, flowId)).then((r) => r.filter((x) => x.contactId === contactId));
  const queueOf = (flowId: string, contactId: string) =>
    db.select().from(schema.automationQueue).where(eq(schema.automationQueue.flowId, flowId)).then((r) => r.filter((x) => x.contactId === contactId));
  const deps = () =>
    ({
      ...worker.defaultDeps(),
      sendText: vi.fn(async () => ({ messageId: "msg_fake" })),
      sendTemplate: vi.fn(async () => ({ messageId: "msg_fake" })),
      waMessageIdOf: async () => null,
    }) as import("@/server/automation/engine").Deps;
  async function parkAtDelay(flowId: string, contactId: string) {
    const first = (await queueOf(flowId, contactId)).find((r) => r.status === "pending");
    expect(first).toBeTruthy();
    await engine.processRow(first as never, deps());
  }
  const cobra = (org: string, contactId: string, over: Record<string, unknown> = {}) =>
    sales.registerServiceSale(org, saleInputSchema.parse({ paymentMethod: "efectivo", amountCents: 5000, serviceId: servicio(org), contactId, ...over }));
  /** Deja al cliente con los 2 sellos del premio (dos cobros) y devuelve el contacto. */
  async function conPremio(org = orgLima) {
    const c = await mkContact(org);
    await cobra(org, c);
    await cobra(org, c);
    return c;
  }
  const card = async (contactId: string) => (await db.select().from(schema.customerLoyaltyCard).where(eq(schema.customerLoyaltyCard.contactId, contactId)))[0]!;

  let redimido: string;
  let porVencer: string;

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    process.env.SALON = "on";
    ({ eq } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    flows = await import("@/server/automation/flows");
    engine = await import("@/server/automation/engine");
    worker = await import("@/server/automation/worker");
    schemas = await import("@/lib/automation-schemas");
    sales = await import("@/server/business/sales-service");
    loyalty = await import("@/server/loyalty/actions");
    reconcile = await import("@/server/automation/loyalty-reconcile");
    expiry = await import("@/server/automation/expiry-reminders");
    ({ saleInputSchema } = await import("@/lib/salon/schemas"));

    const milestones = [{ stamps: 2, title: "Servicio de regalo", rewardType: "service_free", expiresInDays: 5 }] as never;
    for (const [org, tz] of [[orgLima, "America/Lima"], [orgAkl, "Pacific/Auckland"], [orgPlan, "America/Lima"]] as const) {
      await db.insert(schema.organization).values({ id: org, name: `S3 live ${uid} ${tz}` });
      await db.insert(schema.calendarSettings).values({ id: `cal_s3${org}`, organizationId: org, weeklyHours: {}, timezone: tz });
      await db.insert(schema.loyaltySettings).values({ id: `lgs_${org}`, organizationId: org, milestones });
      await db.insert(schema.service).values({ id: servicio(org), organizationId: org, name: "Servicio", priceCents: 5000 });
    }
    redimido = await mkFlow(orgLima, "loyalty_reward_redeemed");
    porVencer = await mkFlow(orgLima, "loyalty_reward_expiring", { daysBefore: 3 });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    for (const org of [orgLima, orgAkl, orgPlan]) await db.delete(schema.organization).where(eq(schema.organization.id, org));
    await db.delete(schema.plan).where(eq(schema.plan.id, planId));
  });

  it("canjear en Caja arranca el flujo «Premio canjeado» una vez, con el premio en el contexto", async () => {
    const c = await conPremio();
    expect(await runsOf(redimido, c)).toHaveLength(0); // ganar el premio no es canjearlo
    await cobra(orgLima, c, { redeemMilestoneStamps: 2 });

    const runs = await runsOf(redimido, c);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.dedupeKey).toMatch(/^loyalty_redeem:/);
    expect((runs[0]!.context as { loyalty: { title: string; milestoneStamps: number } }).loyalty).toMatchObject({ title: "Servicio de regalo", milestoneStamps: 2 });
    expect((await card(c)).rewardUnlocks).toEqual({}); // canjear borra el registro de vigencia
  });

  it("anular la venta del canje cancela lo pendiente del flujo", async () => {
    const c = await conPremio();
    const canje = await cobra(orgLima, c, { redeemMilestoneStamps: 2 });
    await parkAtDelay(redimido, c);
    expect((await queueOf(redimido, c)).some((q) => q.status === "pending")).toBe(true);

    await sales.deleteSale(orgLima, canje.sale.id);

    expect((await runsOf(redimido, c))[0]!.status).toBe("cancelled");
    expect((await queueOf(redimido, c)).some((q) => q.status === "pending")).toBe(false);
    expect((await queueOf(redimido, c)).find((q) => q.status === "cancelled")!.error).toBe("sale_redemption_reversed");
  });

  it("un canje a mano (sin venta) también lo dispara, y repetir el aviso no duplica", async () => {
    const c = await conPremio();
    const r = await loyalty.registerLoyaltyTransaction({ organizationId: orgLima, contactId: c, type: "redeemed", milestoneStamps: 2 });
    await loyalty.announceLoyaltyUnlock(r);
    await loyalty.announceLoyaltyUnlock(r);
    expect(await runsOf(redimido, c)).toHaveLength(1);
  });

  it("reconciliación: recupera un aviso perdido, no repite, no emite un canje anulado y no despierta flujos creados después", async () => {
    const perdido = await conPremio();
    // El canje se confirma pero el proceso muere antes de avisar: no hay `announce`.
    await loyalty.registerLoyaltyTransaction({ organizationId: orgLima, contactId: perdido, type: "redeemed", milestoneStamps: 2 });
    expect(await runsOf(redimido, perdido)).toHaveLength(0);

    const anulado = await conPremio();
    const venta = await cobra(orgLima, anulado, { redeemMilestoneStamps: 2 });
    // Se anula ANTES de que nadie avisara (borra el aviso pendiente y marca el canje): el barrido no lo resucita.
    for (const q of await runsOf(redimido, anulado)) await db.delete(schema.automationRun).where(eq(schema.automationRun.id, q.id));
    await sales.deleteSale(orgLima, venta.sale.id);

    const a = await reconcile.reconcileRedemptions();
    expect(a.enqueued).toBeGreaterThanOrEqual(1);
    expect(await runsOf(redimido, perdido)).toHaveLength(1);
    expect(await runsOf(redimido, anulado)).toHaveLength(0);

    const b = await reconcile.reconcileRedemptions();
    expect(b.enqueued).toBe(0);
    expect(await runsOf(redimido, perdido)).toHaveLength(1);

    // Un flujo nuevo no reacciona a un canje que ya había pasado.
    const tardio = await mkFlow(orgLima, "loyalty_reward_redeemed");
    await reconcile.reconcileRedemptions();
    expect(await runsOf(tardio, perdido)).toHaveLength(0);
    await flows.updateFlow(orgLima, tardio, { active: false });
  });

  it("«Premio por vencer»: avisa una vez cuando entra a la ventana, no el día que se ganó ni si ya lo canjeó", async () => {
    const c = await conPremio();
    const entry = (await card(c)).rewardUnlocks["2"]!;
    expect(entry.expiresOn).toBeTruthy(); // 5 días de vigencia, en la zona del negocio
    const cuando = (dias: number) => new Date(`${entry.expiresOn}T17:00:00.000Z`).getTime() - dias * 86_400_000;

    // El día que se ganó (aunque ya esté dentro de la ventana de 3 días por el plazo corto) no avisa.
    const mismoDia = await expiry.runExpiryReminders(new Date());
    expect(mismoDia.enqueued).toBe(0);
    expect(await runsOf(porVencer, c)).toHaveLength(0);

    // Se «ganó» ayer: ya puede avisar cuando faltan ≤ 3 días.
    await db.update(schema.customerLoyaltyCard).set({ rewardUnlocks: { "2": { ...entry, unlockedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() } } }).where(eq(schema.customerLoyaltyCard.contactId, c));
    const lejos = await expiry.runExpiryReminders(new Date(cuando(4)));
    expect(lejos.enqueued).toBe(0); // faltan 4: aún no
    const cerca = await expiry.runExpiryReminders(new Date(cuando(2)));
    expect(cerca.enqueued).toBe(1);
    const runs = await runsOf(porVencer, c);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.dedupeKey).toBe(`loyalty_expiring:2:${entry.expiresOn}`);
    expect((runs[0]!.context as { loyalty: { expiresOn: string } }).loyalty.expiresOn).toBe(entry.expiresOn);

    // Repetir el barrido no duplica.
    expect((await expiry.runExpiryReminders(new Date(cuando(1)))).enqueued).toBe(0);
    expect(await runsOf(porVencer, c)).toHaveLength(1);

    // Quien ya canjeó no recibe aviso (canjear borra el registro).
    const canjeo = await conPremio();
    const e2 = (await card(canjeo)).rewardUnlocks["2"]!;
    await db.update(schema.customerLoyaltyCard).set({ rewardUnlocks: { "2": { ...e2, unlockedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() } } }).where(eq(schema.customerLoyaltyCard.contactId, canjeo));
    await cobra(orgLima, canjeo, { redeemMilestoneStamps: 2 });
    await expiry.runExpiryReminders(new Date(cuando(2)));
    expect(await runsOf(porVencer, canjeo)).toHaveLength(0);
  });

  it("el vencimiento se evalúa con el día del negocio: Auckland ya está un día adelante de Lima", async () => {
    const avisoLima = await mkFlow(orgLima, "loyalty_reward_expiring", { daysBefore: 1 });
    const avisoAkl = await mkFlow(orgAkl, "loyalty_reward_expiring", { daysBefore: 1 });
    const lima = await conPremio(orgLima);
    const akl = await conPremio(orgAkl);
    // Mismo vencimiento calendario para ambos; se «ganaron» hace 3 días.
    const hace3 = new Date(Date.now() - 3 * 86_400_000).toISOString();
    for (const c of [lima, akl]) {
      await db.update(schema.customerLoyaltyCard).set({ rewardUnlocks: { "2": { unlockedAt: hace3, expiresOn: "2030-06-16" } } }).where(eq(schema.customerLoyaltyCard.contactId, c));
    }
    // 2030-06-14T12:30Z = 14-jun 07:30 en Lima y 15-jun 00:30 en Auckland (UTC+12 en junio). Con aviso de 1 día:
    // en Lima el vencimiento (16) está a 2 días → todavía no; en Auckland está a 1 día → ya entra.
    await expiry.runExpiryReminders(new Date("2030-06-14T12:30:00.000Z"));
    expect(await runsOf(avisoLima, lima)).toHaveLength(0);
    expect(await runsOf(avisoAkl, akl)).toHaveLength(1);
    // Un día después Lima también entra a la ventana.
    await expiry.runExpiryReminders(new Date("2030-06-15T12:30:00.000Z"));
    expect(await runsOf(avisoLima, lima)).toHaveLength(1);
    expect(await runsOf(avisoAkl, akl)).toHaveLength(1);
    await flows.updateFlow(orgLima, avisoLima, { active: false });
  });

  it("límite por plan: con `maxActiveFlows: 1` solo se enciende un flujo; sin límite, todos", async () => {
    await db.insert(schema.plan).values({ id: planId, name: `Plan S3 ${uid}`, slug: `plan-s3-${uid}`, features: { channels: [], modules: [], maxActiveFlows: 1 } as never });
    await db.insert(schema.subscription).values({
      id: `sub_s3${uid}`,
      organizationId: orgPlan,
      planId,
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    });
    const uno = await mkFlow(orgPlan, "lead_created");
    const crear = async () => {
      const f = await flows.createFlow(orgPlan, schemas.flowCreateSchema.parse({ name: `S3 extra ${seq++}`, triggerType: "lead_created", triggerConfig: null }));
      await flows.createStep(orgPlan, f.id, schemas.stepCreateSchema.parse({ stepType: "delay", config: { amount: 1, unit: "hours" }, positionY: 0 }));
      return f.id;
    };
    const dos = await crear();
    await expect(flows.updateFlow(orgPlan, dos, { active: true })).rejects.toMatchObject({ code: "plan_flow_limit", status: 409 });
    expect((await db.select().from(schema.automationFlow).where(eq(schema.automationFlow.id, dos)))[0]!.active).toBe(false);

    // Apagar el primero libera el lugar; repetir «encender» uno ya encendido no cuenta contra el límite.
    await flows.updateFlow(orgPlan, uno, { active: false });
    await flows.updateFlow(orgPlan, dos, { active: true });
    await expect(flows.updateFlow(orgPlan, dos, { active: true })).resolves.toBeTruthy();

    // Sin tope en el plan: se puede encender todo.
    await db.update(schema.plan).set({ features: { channels: [], modules: [] } as never }).where(eq(schema.plan.id, planId));
    await expect(flows.updateFlow(orgPlan, uno, { active: true })).resolves.toBeTruthy();
  });
});
