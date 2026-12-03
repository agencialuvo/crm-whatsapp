import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Gastos fijos contra PostgreSQL REAL (`pnpm test:db`): el desglose y el mes de referencia del punto de
 * equilibrio, el último monto de cada gasto fijo para autocompletar y «Copiar fijos del mes anterior»
 * (fechas, montos editados, aviso ante nombre repetido, todo o nada, aislamiento entre negocios y que los meses
 * anteriores no cambien). Crea sus propias organizaciones y las borra.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("gastos fijos: origen, último monto y copia (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let svc: typeof import("@/server/business/expenses");
  let be: typeof import("@/server/business/break-even");
  let resolvePeriod: (typeof import("@/server/analytics/period"))["resolvePeriod"];
  let SalonError: (typeof import("@/server/business/http"))["SalonError"];

  const tag = Date.now().toString(36);
  const A = `org_gf_a_${tag}`;
  const B = `org_gf_b_${tag}`;
  const TODAY = "2026-11-15";
  const TZ = "America/Lima";
  const period = (from: string, to: string) => resolvePeriod({ from, to, timezone: TZ });

  const add = (org: string, name: string, cents: number, day: string, isFixed = true, notes?: string) =>
    svc.createExpense(org, { name, totalPriceCents: cents, expenseDate: day, isFixed, notes }).then((r) => r.id);

  async function rows(org: string) {
    return db.select().from(schema.expenseItem).where(eq(schema.expenseItem.organizationId, org));
  }

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    svc = await import("@/server/business/expenses");
    be = await import("@/server/business/break-even");
    ({ resolvePeriod } = await import("@/server/analytics/period"));
    ({ SalonError } = await import("@/server/business/http"));
    await db.insert(schema.organization).values([
      { id: A, name: `Fijos A ${tag}`, slug: `gf-a-${tag}` },
      { id: B, name: `Fijos B ${tag}`, slug: `gf-b-${tag}` },
    ]);
  });

  afterAll(async () => {
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, A));
    await db.delete(schema.organization).where(eq(schema.organization.id, B));
  });

  it("autocompletar: devuelve el monto del último gasto de cada nombre fijo (por fecha, no por orden de carga)", async () => {
    await add(A, "Internet", 12_000, "2026-09-10");
    await add(A, "internet", 15_000, "2026-10-10"); // el más reciente por fecha
    await add(A, "Internet", 9_000, "2026-08-10"); // cargado al final, pero el más viejo
    const names = await svc.listExpenseNames(A, "fixed");
    const internet = names.filter((n) => n.name.toLowerCase() === "internet");
    expect(internet).toHaveLength(1);
    expect(internet[0]?.lastTotalCents).toBe(15_000);
    // Un variable no aparece entre los fijos.
    await add(A, "Insumo suelto", 500, "2026-10-10", false);
    expect((await svc.listExpenseNames(A, "fixed")).map((n) => n.name)).not.toContain("Insumo suelto");
  });

  it("punto de equilibrio: sin fijos este mes usa octubre como referencia y lo desglosa", async () => {
    // Octubre tiene Internet (15 000) del test anterior; se suma Alquiler.
    await add(A, "Alquiler", 80_000, "2026-10-28");
    const d = await be.getBreakEven(A, period("2026-11-01", "2026-11-30"), TODAY);
    expect(d.usingPreviousMonthFixedExpenses).toBe(true);
    expect(d.fixedExpenses).toMatchObject({ month: "2026-10", reference: true, from: "2026-10-01", to: "2026-10-31", count: 2 });
    expect(d.fixedExpensesMonthCents).toBe(95_000);
    const names = d.fixedExpenses.lines.map((l) => l.name);
    expect(names).toEqual(["Alquiler", "internet"]); // de mayor a menor monto
    expect(d.fixedExpenses.lines[0]).toMatchObject({ amountCents: 80_000, date: "2026-10-28" });
    expect(d.fixedExpenses.lines.reduce((s, l) => s + l.amountCents, 0)).toBe(d.fixedExpensesMonthCents);
  });

  it("al cargar un fijo de noviembre la cuenta pasa a ese mes, sin referencia", async () => {
    await add(A, "Alquiler", 82_000, "2026-11-28");
    const d = await be.getBreakEven(A, period("2026-11-01", "2026-11-30"), TODAY);
    expect(d.usingPreviousMonthFixedExpenses).toBe(false);
    expect(d.fixedExpenses).toMatchObject({ month: "2026-11", reference: false, count: 1 });
    expect(d.fixedExpensesMonthCents).toBe(82_000);
    expect(d.fixedExpenses.lines.map((l) => l.name)).toEqual(["Alquiler"]);
  });

  it("los variables del mes se informan aparte (mes y rango), sin mover la base ni la meta; otro negocio no cuenta", async () => {
    await add(A, "Bebidas", 4_000, "2026-11-05", false);
    await add(A, "Hielo", 1_000, "2026-11-14", false);
    await add(B, "Bebidas B", 99_000, "2026-11-14", false); // de otro negocio: no se suma
    const month = await be.getBreakEven(A, period("2026-11-01", "2026-11-30"), TODAY);
    expect(month.fixedExpensesMonthCents).toBe(82_000); // la base sigue siendo solo los fijos
    expect(month.operatingExpenses.month).toEqual({ fixedCents: 82_000, variableCents: 5_000, variableCount: 2, totalCents: 87_000 });
    expect(month.operatingExpenses.range).toEqual(month.operatingExpenses.month);
    const margin = month.contributionMargin;
    expect(month.monthlyBreakEvenCents).toBe(Math.round(82_000 / margin));
    expect(month.operatingExpenses.withVariablesMonthlyCents).toBe(Math.round(87_000 / margin));

    // «Ayer» (un solo día): «Gastos operativos» del rango es solo ese día; la base sigue siendo el mes entero.
    const ayer = await be.getBreakEven(A, period("2026-11-14", "2026-11-14"), TODAY);
    expect(ayer.coversWholeMonth).toBe(false);
    expect(ayer.operatingExpenses.range).toEqual({ fixedCents: 0, variableCents: 1_000, variableCount: 1, totalCents: 1_000 });
    expect(ayer.operatingExpenses.month.totalCents).toBe(87_000);
    expect(ayer.fixedExpensesMonthCents).toBe(82_000);
    expect(ayer.monthlyBreakEvenCents).toBe(month.monthlyBreakEvenCents);
  });

  it("copiar: la vista previa trae solo los fijos del mes anterior, con su fecha nueva y el repetido marcado", async () => {
    await db.delete(schema.expenseItem).where(eq(schema.expenseItem.organizationId, B));
    await add(B, "Alquiler", 100_000, "2026-10-31", true, "Local central");
    await add(B, "Luz", 30_000, "2026-10-15");
    await add(B, "Insumos", 7_000, "2026-10-10", false); // variable: no se copia
    await add(B, "Internet", 11_000, "2026-09-20"); // otro mes: no se copia
    await add(B, "LUZ", 1_000, "2026-11-02", false); // mismo nombre este mes (otro tipo, otra ortografía)
    const p = await svc.previewFixedCarryOver(B, TODAY);
    expect(p).toMatchObject({ sourceMonth: "2026-10", targetMonth: "2026-11" });
    expect(p.items.map((i) => i.name)).toEqual(["Alquiler", "Luz"]);
    const alquiler = p.items.find((i) => i.name === "Alquiler")!;
    const luz = p.items.find((i) => i.name === "Luz")!;
    expect(alquiler).toMatchObject({ totalPriceCents: 100_000, sourceDate: "2026-10-31", newDate: "2026-11-30", duplicate: false, notes: "Local central" });
    expect(luz).toMatchObject({ newDate: "2026-11-15", duplicate: true });
  });

  it("copiar con un nombre repetido sin confirmar: 409 y no se crea NADA (todo o nada)", async () => {
    const p = await svc.previewFixedCarryOver(B, TODAY);
    const before = (await rows(B)).length;
    const err = await svc
      .copyFixedExpenses(B, { items: p.items.map((i) => ({ sourceId: i.sourceId, totalPriceCents: i.totalPriceCents })) }, TODAY)
      .catch((e) => e);
    expect(err).toBeInstanceOf(SalonError);
    expect(err).toMatchObject({ code: "duplicate_name", status: 409 });
    expect(String(err.message)).toContain("Luz");
    expect((await rows(B)).length).toBe(before);
  });

  it("copiar solo lo que no se repite, con el monto editado; el mes anterior queda intacto", async () => {
    const octBefore = await svc.getExpensesReport(B, period("2026-10-01", "2026-10-31"));
    const novBefore = await svc.getExpensesReport(B, period("2026-11-01", "2026-11-30"));
    const p = await svc.previewFixedCarryOver(B, TODAY);
    const alquiler = p.items.find((i) => i.name === "Alquiler")!;

    const r = await svc.copyFixedExpenses(B, { items: [{ sourceId: alquiler.sourceId, totalPriceCents: 105_000 }] }, TODAY);
    expect(r.created).toBe(1);

    const copy = (await rows(B)).find((x) => x.id === r.ids[0])!;
    expect(copy).toMatchObject({ organizationId: B, isFixed: true, name: "Alquiler", totalPriceCents: 105_000, notes: "Local central" });
    expect(copy.quantity).toBeNull();
    // Cae el 30 de noviembre (el 31 de octubre no existe en noviembre).
    const nov = await svc.getExpensesReport(B, period("2026-11-01", "2026-11-30"), { kind: "fixed" });
    expect(nov.items.find((i) => i.id === r.ids[0])?.expenseDate).toBe("2026-11-30");

    // Octubre no cambia ni en totales ni en filas; noviembre sube exactamente lo copiado.
    const octAfter = await svc.getExpensesReport(B, period("2026-10-01", "2026-10-31"));
    expect(octAfter.summary).toEqual(octBefore.summary);
    expect(octAfter.items).toEqual(octBefore.items);
    const novAfter = await svc.getExpensesReport(B, period("2026-11-01", "2026-11-30"));
    expect(novAfter.summary.expensesCents).toBe(novBefore.summary.expensesCents + 105_000);
    expect(novAfter.summary.realNetCents).toBe(novBefore.summary.realNetCents - 105_000);
    expect(novAfter.summary.revenueCents).toBe(novBefore.summary.revenueCents);
    // Fuera de noviembre no se creó nada: ningún gasto cae en diciembre.
    expect((await svc.getExpensesReport(B, period("2026-12-01", "2026-12-31"))).summary.expensesCents).toBe(0);
  });

  it("un segundo envío (doble clic) no duplica: ahora el nombre ya existe y pide confirmar", async () => {
    const p = await svc.previewFixedCarryOver(B, TODAY);
    const alquiler = p.items.find((i) => i.name === "Alquiler")!;
    expect(alquiler.duplicate).toBe(true);
    const err = await svc.copyFixedExpenses(B, { items: [{ sourceId: alquiler.sourceId, totalPriceCents: 100_000 }] }, TODAY).catch((e) => e);
    expect(err).toMatchObject({ code: "duplicate_name", status: 409 });
  });

  it("con la confirmación se copian también los repetidos", async () => {
    const p = await svc.previewFixedCarryOver(B, TODAY);
    const luz = p.items.find((i) => i.name === "Luz")!;
    const r = await svc.copyFixedExpenses(B, { items: [{ sourceId: luz.sourceId, totalPriceCents: 31_500 }], confirmDuplicates: true }, TODAY);
    expect(r.created).toBe(1);
    expect((await rows(B)).filter((x) => x.name === "Luz" && x.isFixed)).toHaveLength(2); // el de octubre y el copiado
  });

  it("un monto inválido o un gasto que no es un fijo del mes anterior no crea nada", async () => {
    const p = await svc.previewFixedCarryOver(B, TODAY);
    const before = (await rows(B)).length;
    const luz = p.items.find((i) => i.name === "Luz")!;
    const negative = await svc
      .copyFixedExpenses(B, { items: [{ sourceId: luz.sourceId, totalPriceCents: -5 }], confirmDuplicates: true }, TODAY)
      .catch((e) => e);
    expect(negative).toMatchObject({ code: "invalid_expense", status: 422 });
    // Un variable y uno de septiembre no se pueden copiar aunque se conozca su id.
    const all = await rows(B);
    const variable = all.find((x) => !x.isFixed && x.name === "Insumos")!;
    const september = all.find((x) => x.name === "Internet")!;
    for (const id of [variable.id, september.id]) {
      const err = await svc.copyFixedExpenses(B, { items: [{ sourceId: id, totalPriceCents: 1 }] }, TODAY).catch((e) => e);
      expect(err).toMatchObject({ code: "not_found", status: 404 });
    }
    expect((await rows(B)).length).toBe(before);
  });

  it("aislamiento: un negocio no ve ni copia los gastos de otro", async () => {
    const octB = (await rows(B)).find((x) => x.name === "Alquiler")!;
    const preview = await svc.previewFixedCarryOver(A, TODAY);
    expect(preview.items.map((i) => i.sourceId)).not.toContain(octB.id);
    const before = (await rows(A)).length;
    const err = await svc.copyFixedExpenses(A, { items: [{ sourceId: octB.id, totalPriceCents: 1 }] }, TODAY).catch((e) => e);
    expect(err).toMatchObject({ code: "not_found", status: 404 });
    expect((await rows(A)).length).toBe(before);
  });

  it("dos copias a la vez de lo mismo: solo una crea; la otra recibe el aviso de repetido", async () => {
    await db.delete(schema.expenseItem).where(eq(schema.expenseItem.organizationId, A));
    await add(A, "Seguro", 20_000, "2026-10-20");
    const p = await svc.previewFixedCarryOver(A, TODAY);
    const input = { items: [{ sourceId: p.items[0]!.sourceId, totalPriceCents: 20_000 }] };
    const results = await Promise.allSettled([svc.copyFixedExpenses(A, input, TODAY), svc.copyFixedExpenses(A, input, TODAY)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await rows(A)).filter((x) => x.name === "Seguro")).toHaveLength(2); // octubre + una copia
  });
});
