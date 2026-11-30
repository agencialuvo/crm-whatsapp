import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Auditoría de seguridad — contra PostgreSQL REAL (`pnpm test:db`): el descuento de cumpleaños es de UNA vez por
 * año por cliente. Dos cobros SIMULTÁNEOS del mismo cliente con el descuento no pueden pasar los dos (antes no había
 * candado y ambos veían «no lo usó»). Crea su propia organización y la borra al final.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("cumpleaños: una vez por año aunque se cobre dos veces a la vez", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let sales: typeof import("@/server/business/sales-service");

  const tag = Date.now().toString(36);
  const org = `org_sc${tag}`;
  const contact = `ct_sc${tag}`;
  const service = `srv_sc${tag}`;

  beforeAll(async () => {
    process.env.SALON = "on";
    ({ eq } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    sales = await import("@/server/business/sales-service");
    await db.insert(schema.organization).values({ id: org, name: `Carrera cumpleaños ${tag}` });
    await db.insert(schema.service).values({ id: service, organizationId: org, name: "Corte", priceCents: 5000 });
    await db.insert(schema.contact).values({
      id: contact,
      organizationId: org,
      waIdentity: `51999${tag.slice(-6)}`,
      name: "Cumpleañera",
      birthdayDay: 10,
      birthdayMonth: 11,
    });
    // Los ajustes de fidelidad ya existen en un negocio en marcha. Si los creara la primera venta, su
    // `insert … on conflict` haría esperar a las demás y escondería la carrera que esta prueba busca.
    const loyalty = await import("@/server/loyalty/actions");
    await loyalty.getBirthdayCampaign(org);
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.serviceSale).where(eq(schema.serviceSale.organizationId, org));
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  it("de dos cobros simultáneos con el descuento, solo uno se registra; el otro: birthday_already_used", async () => {
    const venta = () =>
      sales.registerServiceSale(org, {
        contactId: contact,
        items: [{ serviceId: service }],
        // 5000 − 20 % (la campaña por defecto)
        amountCents: 4000,
        paymentMethod: "efectivo",
        birthdayDiscount: true,
      } as never);
    const results = await Promise.allSettled([venta(), venta(), venta()]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const fallos = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(fallos.map((f) => (f.reason as { code?: string }).code)).toEqual(["birthday_already_used", "birthday_already_used"]);
    const filas = await db
      .select({ id: schema.serviceSale.id })
      .from(schema.serviceSale)
      .where(eq(schema.serviceSale.organizationId, org));
    expect(filas).toHaveLength(1);
  }, 60_000);
});
