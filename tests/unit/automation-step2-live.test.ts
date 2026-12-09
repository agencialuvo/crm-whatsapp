import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Paso 2 contra PostgreSQL REAL (`pnpm test:db`): vigencia de premios por hito (con la zona del negocio), canje, el estado
 * de los premios en `contactFacts`, «ya aprovechó el beneficio» (premio y cumpleaños; un canje anulado no cuenta) y una
 * condición Y / O corriendo en el motor. Crea dos organizaciones (Lima y Auckland) y las borra al terminar. Envíos falsos.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("Paso 2: vigencia, beneficios usados y condiciones Y/O (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: typeof import("drizzle-orm").eq;
  let loyalty: typeof import("@/server/loyalty/actions");
  let actions: typeof import("@/server/automation/actions");
  let flows: typeof import("@/server/automation/flows");
  let engine: typeof import("@/server/automation/engine");
  let worker: typeof import("@/server/automation/worker");
  let schemas: typeof import("@/lib/automation-schemas");
  let sales: typeof import("@/server/business/sales-service");
  let slots: typeof import("@/lib/time/slots");
  let saleInputSchema: (typeof import("@/lib/salon/schemas"))["saleInputSchema"];

  const uid = Date.now().toString(36);
  const orgLima = `org_s2l${uid}`;
  const orgAkl = `org_s2a${uid}`;
  const servicio = `srv_s2${uid}`;
  let seq = 0;

  async function mkContact(organizationId = orgLima, name = "Cliente S2") {
    const n = seq++;
    const contactId = `ct_s2${uid}${n}`;
    await db.insert(schema.contact).values({ id: contactId, organizationId, name, waIdentity: `s2-${uid}${n}` });
    await db.insert(schema.conversation).values({ id: `cv_s2${uid}${n}`, organizationId, contactId, lastInboundAt: new Date() });
    return contactId;
  }
  const earn = (organizationId: string, contactId: string) =>
    loyalty.registerLoyaltyTransaction({ organizationId, contactId, type: "earned" });
  const card = async (contactId: string) => (await db.select().from(schema.customerLoyaltyCard).where(eq(schema.customerLoyaltyCard.contactId, contactId)))[0]!;
  const todayOf = (tz: string) => slots.todayInTz(new Date(), tz);

  beforeAll(async () => {
    process.env.AUTOMATIONS = "on";
    process.env.SALON = "on";
    ({ eq } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    loyalty = await import("@/server/loyalty/actions");
    actions = await import("@/server/automation/actions");
    flows = await import("@/server/automation/flows");
    engine = await import("@/server/automation/engine");
    worker = await import("@/server/automation/worker");
    schemas = await import("@/lib/automation-schemas");
    sales = await import("@/server/business/sales-service");
    slots = await import("@/lib/time/slots");
    ({ saleInputSchema } = await import("@/lib/salon/schemas"));

    const milestones = [
      { stamps: 2, title: "Premio con vigencia", rewardType: "service_free", expiresInDays: 5 },
      { stamps: 3, title: "Premio sin vigencia", rewardType: "service_free" },
    ] as never;
    for (const [org, tz] of [[orgLima, "America/Lima"], [orgAkl, "Pacific/Auckland"]] as const) {
      await db.insert(schema.organization).values({ id: org, name: `S2 live ${uid} ${tz}` });
      await db.insert(schema.calendarSettings).values({ id: `cal_s2${org}`, organizationId: org, weeklyHours: {}, timezone: tz });
      await db.insert(schema.loyaltySettings).values({ id: `lgs_${org}`, organizationId: org, milestones });
    }
    await db.insert(schema.service).values({ id: servicio, organizationId: orgLima, name: "Corte", priceCents: 5000 });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    for (const org of [orgLima, orgAkl]) await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  it("al desbloquear anota cuándo y hasta qué DÍA vale, en la zona de cada negocio", async () => {
    for (const [org, tz] of [[orgLima, "America/Lima"], [orgAkl, "Pacific/Auckland"]] as const) {
      const c = await mkContact(org);
      await earn(org, c);
      const before = todayOf(tz);
      const r = await earn(org, c); // 2.º sello: cruza el hito con vigencia
      const after = todayOf(tz);
      expect(r.unlocked.map((m) => m.stamps)).toEqual([2]);
      const entry = (await card(c)).rewardUnlocks["2"]!;
      expect([slots.addDaysISO(before, 5), slots.addDaysISO(after, 5)]).toContain(entry.expiresOn);
      expect(Date.now() - Date.parse(entry.unlockedAt)).toBeLessThan(60_000);
      expect(r.card.rewardUnlocks["2"]).toEqual(entry); // el resultado ya trae la tarjeta con el registro
    }
  });

  it("un hito sin vigencia queda registrado pero no vence; el sello sin cruce no toca el registro", async () => {
    const c = await mkContact();
    await earn(orgLima, c);
    expect(Object.keys((await card(c)).rewardUnlocks)).toEqual([]);
    await earn(orgLima, c);
    await earn(orgLima, c); // 3.º: hito sin vigencia
    const unlocks = (await card(c)).rewardUnlocks;
    expect(unlocks["3"]!.expiresOn).toBeNull();
    expect(unlocks["2"]!.expiresOn).not.toBeNull();
  });

  it("contactFacts: premio vigente → vencido → ninguno; canjear quita el registro", async () => {
    const c = await mkContact();
    expect((await actions.contactFacts(orgLima, c)).rewardStatus).toBe("none");
    await earn(orgLima, c);
    await earn(orgLima, c);
    const f1 = await actions.contactFacts(orgLima, c);
    expect(f1.rewardStatus).toBe("valid");
    expect(f1.today).toBe(todayOf("America/Lima"));

    // El último día de vigencia ya pasó: ese premio venció.
    await db.update(schema.customerLoyaltyCard).set({ rewardUnlocks: { "2": { unlockedAt: "2026-01-01T00:00:00.000Z", expiresOn: "2026-01-06" } } }).where(eq(schema.customerLoyaltyCard.contactId, c));
    expect((await actions.contactFacts(orgLima, c)).rewardStatus).toBe("expired");

    // Canjear (sin venta) consume los sellos y borra el registro del hito.
    await db.update(schema.customerLoyaltyCard).set({ rewardUnlocks: { "2": { unlockedAt: "2026-01-01T00:00:00.000Z", expiresOn: "2099-01-01" } } }).where(eq(schema.customerLoyaltyCard.contactId, c));
    const r = await loyalty.registerLoyaltyTransaction({ organizationId: orgLima, contactId: c, type: "redeemed", milestoneStamps: 2 });
    expect(r.redeemed?.stamps).toBe(2);
    expect((await card(c)).rewardUnlocks).toEqual({});
    expect((await actions.contactFacts(orgLima, c)).rewardStatus).toBe("none");
  });

  it("el aviso del premio lleva su vencimiento en el contexto de la ejecución ({{vence}} sale lleno)", async () => {
    const flow = await flows.createFlow(orgLima, schemas.flowCreateSchema.parse({ name: `S2 premio ${uid}`, triggerType: "loyalty_reward_unlocked", triggerConfig: { stamps: 2 } }));
    await flows.createStep(orgLima, flow.id, schemas.stepCreateSchema.parse({ stepType: "send_whatsapp", config: { content: "Vale hasta el {{vence}}" }, positionY: 0 }));
    await flows.updateFlow(orgLima, flow.id, { active: true });
    const c = await mkContact();
    await earn(orgLima, c);
    const r = await earn(orgLima, c);
    await loyalty.announceLoyaltyUnlock(r);
    const runs = (await db.select().from(schema.automationRun).where(eq(schema.automationRun.flowId, flow.id))).filter((x) => x.contactId === c);
    expect(runs).toHaveLength(1);
    const expiresOn = (r.card.rewardUnlocks["2"] ?? { expiresOn: null }).expiresOn;
    expect(expiresOn).toBeTruthy();
    expect((runs[0]!.context as { loyalty: { expiresOn: string } }).loyalty.expiresOn).toBe(expiresOn);
  });

  it("benefit_used: un premio canjeado cuenta este mes y este año; un canje de una venta anulada, no", async () => {
    const c = await mkContact();
    expect((await actions.contactFacts(orgLima, c, undefined, { benefits: true })).benefitUsed!.loyalty_reward).toEqual({ month: false, year: false });
    // Sin la opción, la consulta extra no se hace.
    expect((await actions.contactFacts(orgLima, c)).benefitUsed).toBeUndefined();

    await earn(orgLima, c);
    await earn(orgLima, c);
    await loyalty.registerLoyaltyTransaction({ organizationId: orgLima, contactId: c, type: "redeemed", milestoneStamps: 2 });
    expect((await actions.contactFacts(orgLima, c, undefined, { benefits: true })).benefitUsed!.loyalty_reward).toEqual({ month: true, year: true });

    // Canje dentro de una venta que luego se anula: el beneficio vuelve a estar disponible.
    const d = await mkContact();
    await earn(orgLima, d);
    await earn(orgLima, d);
    const sale = (await sales.registerServiceSale(orgLima, saleInputSchema.parse({ paymentMethod: "efectivo", amountCents: 5000, serviceId: servicio, contactId: d }))).sale;
    await db.update(schema.customerLoyaltyCard).set({ currentStamps: 5 }).where(eq(schema.customerLoyaltyCard.contactId, d));
    await loyalty.registerLoyaltyTransaction({ organizationId: orgLima, contactId: d, type: "redeemed", milestoneStamps: 2, saleId: sale.id });
    expect((await actions.contactFacts(orgLima, d, undefined, { benefits: true })).benefitUsed!.loyalty_reward.year).toBe(true);
    await sales.deleteSale(orgLima, sale.id);
    expect((await actions.contactFacts(orgLima, d, undefined, { benefits: true })).benefitUsed!.loyalty_reward).toEqual({ month: false, year: false });
  });

  it("benefit_used: el descuento de cumpleaños de este año cuenta; el de otro año o de otro mes se distingue", async () => {
    const year = Number(todayOf("America/Lima").slice(0, 4));
    const mk = async (when: Date) => {
      const c = await mkContact();
      const sale = (await sales.registerServiceSale(orgLima, saleInputSchema.parse({ paymentMethod: "efectivo", amountCents: 5000, serviceId: servicio, contactId: c }))).sale;
      await db.update(schema.serviceSale).set({ birthdayDiscount: true, createdAt: when }).where(eq(schema.serviceSale.id, sale.id));
      return (await actions.contactFacts(orgLima, c, undefined, { benefits: true })).benefitUsed!.birthday;
    };
    expect(await mk(new Date())).toEqual({ month: true, year: true });
    expect(await mk(new Date(Date.UTC(year - 1, 5, 15, 12)))).toEqual({ month: false, year: false });
  });

  it("una condición Y / O corre en el motor: manda solo a quien cumple la combinación", async () => {
    const sent: string[] = [];
    const deps = () =>
      ({
        ...worker.defaultDeps(),
        sendText: vi.fn(async (i: { text: string }) => (sent.push(i.text), { messageId: "msg_fake" })),
        sendTemplate: vi.fn(async () => ({ messageId: "msg_fake" })),
        waMessageIdOf: async () => null,
      }) as import("@/server/automation/engine").Deps;
    const mkFlow = async (rule: unknown, text: string) => {
      const flow = await flows.createFlow(orgLima, schemas.flowCreateSchema.parse({ name: `S2 ${text} ${uid}`, triggerType: "sale_completed", triggerConfig: {} }));
      await flows.createStep(orgLima, flow.id, schemas.stepCreateSchema.parse({ stepType: "condition", config: { rule }, positionY: 0 }));
      await flows.createStep(orgLima, flow.id, schemas.stepCreateSchema.parse({ stepType: "send_whatsapp", config: { content: text }, positionY: 100 }));
      await flows.updateFlow(orgLima, flow.id, { active: true });
      return flow.id;
    };
    const todo = async (flowId: string) => {
      const d = deps();
      for (let i = 0; i < 10; i++) {
        const next = (await db.select().from(schema.automationQueue).where(eq(schema.automationQueue.flowId, flowId))).find((r) => r.status === "pending");
        if (!next) break;
        await engine.processRow(next as never, d);
      }
    };
    // Y: 2+ sellos Y un premio vigente. O: 2+ sellos O ya aprovechó un premio este año.
    const fAll = await mkFlow({ type: "all_of", rules: [{ type: "metric_compare", metric: "stamps", op: "gte", value: 2 }, { type: "reward_status", status: "valid" }] }, "AND-ok");
    const fAny = await mkFlow({ type: "any_of", rules: [{ type: "metric_compare", metric: "stamps", op: "gte", value: 5 }, { type: "benefit_used", benefit: "loyalty_reward", period: "year" }] }, "OR-ok");

    const c = await mkContact();
    const cobra = () => sales.registerServiceSale(orgLima, saleInputSchema.parse({ paymentMethod: "efectivo", amountCents: 5000, serviceId: servicio, contactId: c }));
    await cobra(); // 1 sello
    await todo(fAll);
    await todo(fAny);
    expect(sent).toEqual([]); // 1 sello: ni Y ni O

    await cobra(); // 2.º sello: premio vigente
    await todo(fAll);
    await todo(fAny);
    expect(sent).toEqual(["AND-ok"]); // Y sí; O todavía no (1 sello < 5 y no canjeó)

    await loyalty.registerLoyaltyTransaction({ organizationId: orgLima, contactId: c, type: "redeemed", milestoneStamps: 2 });
    await cobra();
    await todo(fAny);
    expect(sent).toEqual(["AND-ok", "OR-ok"]); // ahora aprovechó un premio este año
  });
});
