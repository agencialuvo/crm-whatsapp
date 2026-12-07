import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Punto de equilibrio contra PostgreSQL REAL (`pnpm test:db`): la tasa de comisión sale del MES entero, así que
 * cambiar de rango no mueve el margen ni la meta; un mes con fijos muy por debajo del anterior avisa sin cambiar la
 * base; un rango que cruza de mes lo dice. Crea su propia organización y la borra.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("punto de equilibrio: tasa anclada al mes (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let svc: typeof import("@/server/business/expenses");
  let be: typeof import("@/server/business/break-even");
  let resolvePeriod: (typeof import("@/server/analytics/period"))["resolvePeriod"];

  const tag = Date.now().toString(36);
  const ORG = `org_bt_${tag}`;
  const SERVICE = `svc_bt_${tag}`;
  const TODAY = "2026-11-15";
  const TZ = "America/Lima";
  const period = (from: string, to: string) => resolvePeriod({ from, to, timezone: TZ });
  const sale = (id: string, day: string, amount: number, commission: number) =>
    db.insert(schema.serviceSale).values({
      id: `sls_bt_${id}${tag}`,
      organizationId: ORG,
      customerName: "Cliente",
      serviceId: SERVICE,
      amountCents: amount,
      staffCommissionCents: commission,
      businessNetCents: amount - commission,
      paymentMethod: "efectivo",
      createdAt: new Date(`${day}T17:00:00Z`),
    });

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    svc = await import("@/server/business/expenses");
    be = await import("@/server/business/break-even");
    ({ resolvePeriod } = await import("@/server/analytics/period"));
    await db.insert(schema.organization).values({ id: ORG, name: `BE tasa ${tag}`, slug: `bt-${tag}` });
    await db.insert(schema.service).values({ id: SERVICE, organizationId: ORG, name: "Corte", priceCents: 10_000 });
    // Del 2 al 11: 10 ventas al 40 %. El 14: una venta sin comisión (si la tasa saliera del rango «Ayer», sería 0 %).
    for (let i = 2; i <= 11; i++) await sale(`m${i}`, `2026-11-${String(i).padStart(2, "0")}`, 10_000, 4_000);
    await sale("ayer", "2026-11-14", 10_000, 0);
    await svc.createExpense(ORG, { name: "Alquiler", totalPriceCents: 300_000, expenseDate: "2026-11-05", isFixed: true });
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.serviceSale).where(eq(schema.serviceSale.organizationId, ORG));
    await db.delete(schema.service).where(eq(schema.service.organizationId, ORG));
    await db.delete(schema.organization).where(eq(schema.organization.id, ORG));
  });

  it("el margen y las metas no cambian con el rango elegido", async () => {
    const mes = await be.getBreakEven(ORG, period("2026-11-01", "2026-11-30"), TODAY);
    const ayer = await be.getBreakEven(ORG, period("2026-11-14", "2026-11-14"), TODAY);
    const semana = await be.getBreakEven(ORG, period("2026-11-09", "2026-11-15"), TODAY);
    expect(mes.commissionRateSource).toBe("period");
    // 40 000 de comisión sobre 110 000 de ingresos del mes.
    expect(mes.commissionRate).toBeCloseTo(40_000 / 110_000, 6);
    for (const d of [ayer, semana]) {
      expect(d.commissionRate).toBe(mes.commissionRate);
      expect(d.contributionMargin).toBe(mes.contributionMargin);
      expect(d.monthlyBreakEvenCents).toBe(mes.monthlyBreakEvenCents);
      expect(d.dailyBreakEvenCents).toBe(mes.dailyBreakEvenCents);
    }
    // Los ingresos del rango sí son los del rango.
    expect(ayer.revenueCents).toBe(10_000);
  });

  it("un rango que cruza de mes se marca y se mide contra el mes de la fecha final", async () => {
    const d = await be.getBreakEven(ORG, period("2026-10-28", "2026-11-03"), TODAY);
    expect(d.crossesMonths).toBe(true);
    expect(d.month).toBe("2026-11");
    const mes = await be.getBreakEven(ORG, period("2026-11-01", "2026-11-30"), TODAY);
    expect(mes.crossesMonths).toBe(false);
  });

  it("fijos muy por debajo del mes anterior: avisa, pero la base sigue siendo lo cargado", async () => {
    await svc.createExpense(ORG, { name: "Alquiler", totalPriceCents: 1_000_000, expenseDate: "2026-10-05", isFixed: true });
    const d = await be.getBreakEven(ORG, period("2026-11-01", "2026-11-30"), TODAY);
    expect(d.fixedExpensesMonthCents).toBe(300_000);
    expect(d.usingPreviousMonthFixedExpenses).toBe(false);
    expect(d.sparseFixedHint).toEqual({ month: "2026-10", previousCents: 1_000_000, previousCount: 1 });
  });
});
