import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * 0104 — Eliminar y desactivar servicios contra PostgreSQL REAL (`pnpm test:db`). Sin historial se borra; con
 * ventas o citas se ARCHIVA: sale del catálogo, no se vende ni se agenda de nuevo, su cita ya agendada se cobra
 * igual, y en Caja y el Panel se ve como «Servicio sin nombre» sin que cambie ni un monto ni una comisión.
 * Crea su propia organización y la borra al final.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("servicios: eliminar sin historial vs. archivar con historial", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let catalog: typeof import("@/server/business/catalog");
  let sales: typeof import("@/server/business/sales-service");
  let agenda: typeof import("@/server/agenda/service");
  let period: ReturnType<(typeof import("@/server/analytics/period"))["resolvePeriod"]>;

  const tag = Date.now().toString(36);
  const org = `org_sa${tag}`;
  const contact = `ct_sa${tag}`;
  const srv = (k: string) => `srv_${k}${tag}`;
  const future = new Date(Date.now() + 3 * 86_400_000);

  /** Una venta ya cobrada, con su comisión fijada (como la dejó Caja). */
  async function soldWith(serviceId: string, id: string, amountCents: number, commissionCents: number) {
    await db.insert(schema.serviceSale).values({
      id: `sls_${id}${tag}`,
      organizationId: org,
      contactId: contact,
      customerName: "Cliente prueba",
      serviceId,
      amountCents,
      staffCommissionCents: commissionCents,
      businessNetCents: amountCents - commissionCents,
      paymentMethod: "efectivo",
    });
    await db.insert(schema.serviceSaleItem).values({
      id: `ssi_${id}${tag}`,
      organizationId: org,
      saleId: `sls_${id}${tag}`,
      serviceId,
      amountCents,
    });
  }

  beforeAll(async () => {
    process.env.SALON = "on";
    ({ eq } = await import("drizzle-orm"));
    const m = await import("@/lib/db");
    db = m.getDb();
    schema = m.schema;
    catalog = await import("@/server/business/catalog");
    sales = await import("@/server/business/sales-service");
    agenda = await import("@/server/agenda/service");
    const { resolvePeriod } = await import("@/server/analytics/period");
    const today = new Date().toISOString().slice(0, 10);
    period = resolvePeriod({ from: today, to: today, timezone: "UTC" });

    await db.insert(schema.organization).values({ id: org, name: `Archivar servicios ${tag}` });
    await db.insert(schema.contact).values({
      id: contact,
      organizationId: org,
      waIdentity: `51988${tag.slice(-6)}`,
      name: "Cliente prueba",
    });
    // A: sin nada · B y C: con ventas · D: solo una cita a futuro · E y F: para el lote (F con venta)
    await db.insert(schema.service).values(
      ["a", "b", "c", "d", "e", "f"].map((k) => ({
        id: srv(k),
        organizationId: org,
        name: `Servicio ${k.toUpperCase()}`,
        priceCents: 3000,
      }))
    );
    await soldWith(srv("b"), "b1", 5000, 1000);
    await soldWith(srv("c"), "c1", 2000, 400);
    await soldWith(srv("c"), "c2", 2000, 400);
    await soldWith(srv("f"), "f1", 1500, 0);
    await db.insert(schema.booking).values({
      id: `bk_d${tag}`,
      organizationId: org,
      contactId: contact,
      serviceId: srv("d"),
      scheduledAt: future,
      durationMinutes: 30,
    });
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.serviceSale).where(eq(schema.serviceSale.organizationId, org));
    await db.delete(schema.booking).where(eq(schema.booking.organizationId, org));
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  const rowOf = async (id: string) =>
    (await db.select().from(schema.service).where(eq(schema.service.id, id)).limit(1))[0];

  it("sin historial: se elimina de verdad", async () => {
    expect((await catalog.serviceRemovalImpact(org, srv("a"))).action).toBe("delete");
    await expect(catalog.deleteService(org, srv("a"))).resolves.toEqual({ action: "deleted" });
    expect(await rowOf(srv("a"))).toBeUndefined();
  });

  it("con ventas: se archiva, sale del catálogo y no se edita ni reactiva; Caja muestra «Servicio sin nombre» sin tocar montos", async () => {
    const before = await sales.getSalesReport(org, period);
    const salesBefore = await db.select().from(schema.serviceSale).where(eq(schema.serviceSale.organizationId, org));

    expect(await catalog.serviceRemovalImpact(org, srv("b"))).toMatchObject({ action: "archive", sales: 2 });
    await expect(catalog.deleteService(org, srv("b"))).resolves.toEqual({ action: "archived" });
    await expect(catalog.deleteService(org, srv("c"))).resolves.toEqual({ action: "archived" });

    const b = await rowOf(srv("b"));
    expect(b).toMatchObject({ name: "Servicio B", active: false });
    expect(b!.deletedAt).toBeInstanceOf(Date);
    const listed = (await catalog.listServices(org)).map((s) => s.id);
    expect(listed).not.toContain(srv("b"));
    expect(listed).not.toContain(srv("c"));
    await expect(catalog.updateService(org, srv("b"), { active: true })).rejects.toMatchObject({ code: "not_found" });
    await expect(catalog.deleteService(org, srv("b"))).rejects.toMatchObject({ code: "not_found" });

    // Montos, comisiones y totales: idénticos.
    const salesAfter = await db.select().from(schema.serviceSale).where(eq(schema.serviceSale.organizationId, org));
    expect(salesAfter).toEqual(salesBefore);
    const after = await sales.getSalesReport(org, period);
    expect(after.totals).toEqual(before.totals);
    expect(after.byStaff).toEqual(before.byStaff);

    // Historial: la etiqueta; ranking: los dos archivados en UNA sola fila.
    const names = after.rows.map((r) => r.itemName);
    expect(names.filter((n) => n === "Servicio sin nombre")).toHaveLength(3);
    expect(names).not.toContain("Servicio B");
    const archivedRows = after.byItem.filter((i) => i.name === "Servicio sin nombre");
    expect(archivedRows).toHaveLength(1);
    expect(archivedRows[0]).toMatchObject({ itemId: "srv_archivado", count: 3, revenueCents: 9000 });
  });

  it("solo con una cita a futuro: se archiva y avisa de la cita; esa cita se cobra igual, pero no se vende ni agenda de nuevo", async () => {
    expect(await catalog.serviceRemovalImpact(org, srv("d"))).toMatchObject({
      action: "archive",
      sales: 0,
      bookings: 1,
      upcomingBookings: 1,
    });
    await expect(catalog.deleteService(org, srv("d"))).resolves.toEqual({ action: "archived" });

    // Venta NUEVA con un servicio archivado: rechazada.
    await expect(
      sales.registerServiceSale(org, {
        contactId: contact,
        items: [{ serviceId: srv("b") }],
        amountCents: 3000,
        paymentMethod: "efectivo",
      } as never)
    ).rejects.toMatchObject({ code: "item_archived" });

    // Cita NUEVA con un servicio archivado: rechazada.
    await expect(
      agenda.createSessionBooking({
        organizationId: org,
        startUtc: new Date(Date.now() + 5 * 86_400_000).toISOString(),
        source: "manual",
        contactId: contact,
        serviceId: srv("d"),
        requireOffer: false,
      })
    ).rejects.toMatchObject({ code: "invalid" });

    // La cita que YA estaba agendada con él: se cobra.
    const charged = await sales.registerServiceSale(org, {
      contactId: contact,
      bookingId: `bk_d${tag}`,
      items: [{ serviceId: srv("d") }],
      amountCents: 3000,
      paymentMethod: "efectivo",
    } as never);
    expect(charged.sale.amountCents).toBe(3000);
    expect(charged.sale.itemName).toBe("Servicio sin nombre");
  });

  it("en lote: el que no tiene historial se borra y el que tiene ventas se archiva", async () => {
    await expect(catalog.removeCatalogItems(org, "service", [srv("e"), srv("f")])).resolves.toEqual({
      deleted: 1,
      deactivated: 0,
      archived: 1,
      missing: 0,
    });
    expect(await rowOf(srv("e"))).toBeUndefined();
    expect((await rowOf(srv("f")))!.deletedAt).toBeInstanceOf(Date);
  });
});
