import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Paso 1 de la auditoría, contra PostgreSQL REAL (`pnpm test:db`): anular o editar una venta cancela lo que quedaba
 * pendiente de ella, y editar una venta que no cambia el sello NO vuelve a emitir el evento. Crea su propia organización
 * (programa con premio en el sello 2) y la borra al terminar. Los envíos son falsos.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("anular / editar una venta cancela lo pendiente (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: typeof import("drizzle-orm").eq;
  let flows: typeof import("@/server/automation/flows");
  let engine: typeof import("@/server/automation/engine");
  let worker: typeof import("@/server/automation/worker");
  let schemas: typeof import("@/lib/automation-schemas");
  let sales: typeof import("@/server/business/sales-service");
  let saleInputSchema: (typeof import("@/lib/salon/schemas"))["saleInputSchema"];
  let saleEditSchema: (typeof import("@/lib/salon/schemas"))["saleEditSchema"];

  const uid = Date.now().toString(36);
  const org = `org_sc${uid}`;
  const servicio = `srv_sc${uid}`;
  let seq = 0;

  async function mkContact(name = "Cliente SC") {
    const n = seq++;
    const contactId = `ct_sc${uid}${n}`;
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name, waIdentity: `sc-${uid}${n}` });
    await db.insert(schema.conversation).values({ id: `cv_sc${uid}${n}`, organizationId: org, contactId, lastInboundAt: new Date() });
    return contactId;
  }
  async function mkFlow(triggerType: string, triggerConfig: Record<string, unknown> | null = null) {
    const flow = await flows.createFlow(org, schemas.flowCreateSchema.parse({ name: `SC ${uid}${seq++}`, triggerType, triggerConfig }));
    // Un `delay` primero: tras procesarlo, el mensaje queda PENDIENTE en el futuro (lo que debe cancelarse).
    const specs = [
      { stepType: "delay", config: { amount: 1, unit: "hours" } },
      { stepType: "send_whatsapp", config: { content: "Gracias" } },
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
  /** Procesa el `delay` inicial: deja el mensaje como tarea pendiente a una hora. */
  async function parkAtDelay(flowId: string, contactId: string) {
    const first = (await queueOf(flowId, contactId)).find((r) => r.status === "pending");
    expect(first).toBeTruthy();
    await engine.processRow(first as never, deps());
  }
  const cobra = async (contactId: string, amountCents = 5000) =>
    (await sales.registerServiceSale(org, saleInputSchema.parse({ paymentMethod: "efectivo", amountCents, serviceId: servicio, contactId }))).sale;
  const editInput = (over: Record<string, unknown>) =>
    saleEditSchema.parse({ items: [{ serviceId: servicio }], staffId: null, amountCents: 5000, ...over });
  const tarjeta = async (contactId: string) => (await db.select().from(schema.customerLoyaltyCard).where(eq(schema.customerLoyaltyCard.contactId, contactId)))[0];

  let porSello: string;
  let porVenta: string;
  let porPremio: string;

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
    ({ saleInputSchema, saleEditSchema } = await import("@/lib/salon/schemas"));

    await db.insert(schema.organization).values({ id: org, name: `Cancelar venta live ${uid}` });
    await db.insert(schema.service).values({ id: servicio, organizationId: org, name: "Corte", priceCents: 5000 });
    await db.insert(schema.loyaltySettings).values({
      id: `lgs_sc${uid}`,
      organizationId: org,
      milestones: [{ stamps: 2, title: "20% de descuento", rewardType: "percentage_discount", discountPercentage: 20 }] as never,
    });
    porSello = await mkFlow("loyalty_stamp_earned");
    porVenta = await mkFlow("sale_completed");
    porPremio = await mkFlow("loyalty_reward_unlocked", { stamps: 2 });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  it("anular la venta cancela las ejecuciones y tareas pendientes de su sello y de su cobro", async () => {
    const c = await mkContact();
    const sale = await cobra(c);
    await parkAtDelay(porSello, c);
    await parkAtDelay(porVenta, c);
    for (const f of [porSello, porVenta]) {
      expect((await runsOf(f, c))[0]!.status).toBe("waiting");
      expect((await queueOf(f, c)).some((q) => q.status === "pending")).toBe(true);
    }

    await sales.deleteSale(org, sale.id);

    for (const f of [porSello, porVenta]) {
      expect((await runsOf(f, c))[0]!.status).toBe("cancelled");
      const qs = await queueOf(f, c);
      expect(qs.some((q) => q.status === "pending")).toBe(false);
      expect(qs.filter((q) => q.status === "cancelled").length).toBeGreaterThan(0);
    }
    expect((await queueOf(porSello, c)).find((q) => q.status === "cancelled")!.error).toBe("sale_stamp_reversed");
    expect((await queueOf(porVenta, c)).find((q) => q.status === "cancelled")!.error).toBe("sale_voided");
    expect((await tarjeta(c))!.currentStamps).toBe(0);
  });

  it("anular la venta del sello que ganó un premio cancela también el flujo del premio", async () => {
    const c = await mkContact();
    await cobra(c);
    const second = await cobra(c); // sello 2: cruza el hito
    expect((await runsOf(porPremio, c)).length).toBe(1);
    await parkAtDelay(porPremio, c);

    await sales.deleteSale(org, second.id);

    expect((await runsOf(porPremio, c))[0]!.status).toBe("cancelled");
    expect((await queueOf(porPremio, c)).some((q) => q.status === "pending")).toBe(false);
    // El sello 1 (otra venta) sigue vigente.
    expect((await tarjeta(c))!.currentStamps).toBe(1);
  });

  it("editar el monto sin cambiar el sello NO emite un segundo evento ni duplica el sello", async () => {
    const c = await mkContact();
    const sale = await cobra(c);
    const stampsBefore = (await runsOf(porSello, c)).length;
    expect(stampsBefore).toBe(1);

    await sales.updateSale(org, sale.id, editInput({ amountCents: 6000 }), "user_sc");
    await sales.updateSale(org, sale.id, editInput({ amountCents: 7000 }), "user_sc");

    expect((await runsOf(porSello, c)).length).toBe(1);
    expect((await tarjeta(c))!.currentStamps).toBe(1);
    const earned = await db.select().from(schema.loyaltyTransaction).where(eq(schema.loyaltyTransaction.saleId, sale.id));
    expect(earned.filter((t) => t.type === "earned")).toHaveLength(1);
  });

  it("cambiar el cliente de la venta cancela lo pendiente del cliente anterior y da UN sello al nuevo", async () => {
    const a = await mkContact("Ana SC");
    const b = await mkContact("Beto SC");
    const sale = await cobra(a);
    await parkAtDelay(porVenta, a);
    await parkAtDelay(porSello, a);

    await sales.updateSale(org, sale.id, editInput({ contactId: b }), "user_sc");

    // El cobro y el sello de A ya no existen.
    expect((await runsOf(porVenta, a))[0]!.status).toBe("cancelled");
    expect((await runsOf(porSello, a))[0]!.status).toBe("cancelled");
    expect((await tarjeta(a))!.currentStamps).toBe(0);
    // B recibe su sello (un solo evento).
    expect((await tarjeta(b))!.currentStamps).toBe(1);
    expect((await runsOf(porSello, b)).length).toBe(1);
  });

  it("cambiar a OTRO contacto con el MISMO nombre cuenta como cambio real (por id, no por nombre)", async () => {
    const a = await mkContact("Homónimo SC");
    const b = await mkContact("Homónimo SC");
    const sale = await cobra(a);
    await parkAtDelay(porVenta, a);
    const edits = () => db.select().from(schema.serviceSaleEdit).where(eq(schema.serviceSaleEdit.saleId, sale.id));

    const res = await sales.updateSale(org, sale.id, editInput({ contactId: b }), "user_sc");

    expect(res.changed).toBe(true);
    const [row] = await db.select().from(schema.serviceSale).where(eq(schema.serviceSale.id, sale.id));
    expect(row!.contactId).toBe(b);
    expect(await edits()).toHaveLength(1);
    // Efectos: lo pendiente de A se cancela, el sello pasa de A a B.
    expect((await runsOf(porVenta, a))[0]!.status).toBe("cancelled");
    expect((await tarjeta(a))!.currentStamps).toBe(0);
    expect((await tarjeta(b))!.currentStamps).toBe(1);

    // Idempotencia: repetir la misma edición (ya es de B) no cambia nada ni deja otra auditoría.
    const again = await sales.updateSale(org, sale.id, editInput({ contactId: b }), "user_sc");
    expect(again.changed).toBe(false);
    expect(await edits()).toHaveLength(1);
    expect((await tarjeta(b))!.currentStamps).toBe(1);
  });
});
