import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Gastos fijos recurrentes contra PostgreSQL REAL (`pnpm test:db`): crear con «hasta el mes» o continuo, el aviso de un
 * inicio pasado, la idempotencia (también tras borrar un gasto generado y con dos barridos a la vez), detener sin tocar
 * lo ya creado, que los cierres de Caja y los meses anteriores no cambien, «Hacer recurrente», el aislamiento entre
 * negocios y el punto de equilibrio (mes en curso, proyección de un mes futuro y sin arrastrar lo vencido).
 * Crea sus propias organizaciones y las borra.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("gastos fijos recurrentes (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let and: (typeof import("drizzle-orm"))["and"];
  let gte: (typeof import("drizzle-orm"))["gte"];
  let lte: (typeof import("drizzle-orm"))["lte"];
  let svc: typeof import("@/server/business/expenses");
  let rec: typeof import("@/server/business/expense-recurrence");
  let be: typeof import("@/server/business/break-even");
  let resolvePeriod: (typeof import("@/server/analytics/period"))["resolvePeriod"];
  let SalonError: (typeof import("@/server/business/http"))["SalonError"];

  const tag = Date.now().toString(36);
  const orgs = ["a", "b", "c", "d", "e", "f"].map((k) => `org_rec_${k}_${tag}`);
  const [A, B, C, D, E, F] = orgs as [string, string, string, string, string, string];
  const TODAY = "2026-11-15";
  const TZ = "America/Lima";
  const period = (from: string, to: string) => resolvePeriod({ from, to, timezone: TZ });

  const fixed = (org: string, name: string, cents: number, day: string, repeat?: Parameters<typeof svc.createExpense>[1]["repeat"], today = TODAY) =>
    svc.createExpense(org, { name, totalPriceCents: cents, expenseDate: day, isFixed: true, repeat }, today);
  const items = (org: string) => db.select().from(schema.expenseItem).where(eq(schema.expenseItem.organizationId, org));
  const runs = (org: string) => db.select().from(schema.expenseRecurrenceRun).where(eq(schema.expenseRecurrenceRun.organizationId, org));
  const templates = (org: string) => db.select().from(schema.expenseRecurrence).where(eq(schema.expenseRecurrence.organizationId, org));
  const dayOf = (d: Date) => d.toISOString().slice(0, 10);

  beforeAll(async () => {
    ({ eq, and, gte, lte } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    svc = await import("@/server/business/expenses");
    rec = await import("@/server/business/expense-recurrence");
    be = await import("@/server/business/break-even");
    ({ resolvePeriod } = await import("@/server/analytics/period"));
    ({ SalonError } = await import("@/server/business/http"));
    await db.insert(schema.organization).values(orgs.map((id, i) => ({ id, name: `Rec ${i} ${tag}`, slug: `rec-${i}-${tag}` })));
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of orgs) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  it("continuo desde este mes: crea la plantilla y el primer mes; los meses futuros NO se crean", async () => {
    const r = await fixed(A, "Alquiler", 80_000, "2026-11-05", { mode: "forever" });
    expect(r.recurrenceId).toBeTruthy();
    expect(r.generated).toBe(0);
    const [t] = await templates(A);
    expect(t).toMatchObject({ name: "Alquiler", totalPriceCents: 80_000, dayOfMonth: 5, startMonth: "2026-11", endMonth: null, stoppedAt: null });
    expect(await items(A)).toHaveLength(1);
    expect((await runs(A)).map((x) => [x.period, x.expenseId === r.id])).toEqual([["2026-11", true]]);
  });

  it("un inicio pasado exige confirmar; con la confirmación genera los meses hasta hoy y su created_at es su fecha", async () => {
    const before = (await items(B)).length;
    const err = await fixed(B, "Internet", 12_000, "2026-09-10", { mode: "forever" }).catch((e) => e);
    expect(err).toBeInstanceOf(SalonError);
    expect(err).toMatchObject({ code: "past_start", status: 409 });
    expect(await items(B)).toHaveLength(before);
    expect(await templates(B)).toHaveLength(0);

    const r = await fixed(B, "Internet", 12_000, "2026-09-10", { mode: "forever", confirmPastStart: true });
    expect(r.generated).toBe(2); // octubre y noviembre
    const rows = (await items(B)).sort((x, y) => x.expenseDate.getTime() - y.expenseDate.getTime());
    expect(rows.map((x) => dayOf(x.expenseDate))).toEqual(["2026-09-10", "2026-10-10", "2026-11-10"]);
    expect(rows.every((x) => x.isFixed && x.totalPriceCents === 12_000 && x.quantity === null)).toBe(true);
    // Lo generado lleva created_at igual a su fecha de gasto (no «ahora»).
    for (const g of rows.slice(1)) expect(g.createdAt.getTime()).toBe(g.expenseDate.getTime());
    expect((await runs(B)).map((x) => x.period).sort()).toEqual(["2026-09", "2026-10", "2026-11"]);
  });

  it("hasta un mes: no pasa de él aunque pasen los meses; continuo sigue", async () => {
    await fixed(C, "Préstamo", 30_000, "2026-11-28", { mode: "until", untilMonth: "2026-12" });
    await fixed(C, "Seguro", 9_000, "2026-11-03", { mode: "forever" });
    // Fin de diciembre: se crea diciembre de ambos.
    expect((await rec.materializeRecurrences(C, "2026-12-20")).created).toBe(2);
    // Febrero de 2027: solo sigue el continuo (enero y febrero); el préstamo ya terminó en diciembre.
    expect((await rec.materializeRecurrences(C, "2027-02-10")).created).toBe(2);
    const byName = (n: string) => items(C).then((r) => r.filter((x) => x.name === n).map((x) => dayOf(x.expenseDate)).sort());
    expect(await byName("Préstamo")).toEqual(["2026-11-28", "2026-12-28"]);
    expect(await byName("Seguro")).toEqual(["2026-11-03", "2026-12-03", "2027-01-03", "2027-02-03"]);
  });

  it("un día que el mes no tiene cae en su último día", async () => {
    await fixed(D, "Cuota", 5_000, "2026-10-31", { mode: "forever", confirmPastStart: true });
    const days = (await items(D)).map((x) => dayOf(x.expenseDate)).sort();
    expect(days).toEqual(["2026-10-31", "2026-11-30"]);
  });

  it("idempotente: repetir el barrido, o dos a la vez, no duplica", async () => {
    const before = (await items(C)).length;
    expect((await rec.materializeRecurrences(C, "2027-02-10")).created).toBe(0);
    await fixed(E, "Luz", 4_000, "2026-10-12", { mode: "forever", confirmPastStart: true });
    // Pasa un mes sin que nadie abra la app: dos barridos simultáneos generan diciembre una sola vez.
    const [x, y] = await Promise.all([rec.materializeRecurrences(E, "2026-12-02"), rec.materializeRecurrences(E, "2026-12-02")]);
    expect(x.created + y.created).toBe(1);
    expect((await items(E)).filter((i) => dayOf(i.expenseDate) === "2026-12-12")).toHaveLength(1);
    expect(await items(C)).toHaveLength(before);
  });

  it("borrar un gasto generado NO lo regenera: el mes queda registrado", async () => {
    const [victim] = (await items(E)).filter((i) => dayOf(i.expenseDate) === "2026-12-12");
    await svc.deleteExpense(E, victim!.id);
    const registered = (await runs(E)).find((r) => r.period === "2026-12");
    expect(registered).toBeTruthy();
    expect(registered?.expenseId).toBeNull(); // ON DELETE SET NULL
    expect((await rec.materializeRecurrences(E, "2026-12-20")).created).toBe(0);
    expect((await items(E)).some((i) => dayOf(i.expenseDate) === "2026-12-12")).toBe(false);
    // Enero sí se crea.
    expect((await rec.materializeRecurrences(E, "2027-01-20")).created).toBe(1);
  });

  it("detener fija el fin en el mes en curso y no toca ningún gasto ya creado ni los meses anteriores", async () => {
    const octBefore = await svc.getExpensesReport(B, period("2026-10-01", "2026-10-31"));
    const novBefore = await svc.getExpensesReport(B, period("2026-11-01", "2026-11-30"));
    const itemsBefore = (await items(B)).map((i) => [i.id, i.totalPriceCents, i.expenseDate.getTime()]).sort();
    const [t] = await templates(B);

    const out = await rec.stopRecurrence(B, t!.id, "2026-11-20");
    expect(out).toEqual({ result: "ended", endMonth: "2026-11" });
    const [after] = await templates(B);
    expect(after).toMatchObject({ endMonth: "2026-11" });
    expect(after?.stoppedAt).toBeInstanceOf(Date);

    // Nada de lo ya creado cambió.
    expect((await items(B)).map((i) => [i.id, i.totalPriceCents, i.expenseDate.getTime()]).sort()).toEqual(itemsBefore);
    expect((await svc.getExpensesReport(B, period("2026-10-01", "2026-10-31"))).summary).toEqual(octBefore.summary);
    expect((await svc.getExpensesReport(B, period("2026-11-01", "2026-11-30"))).summary).toEqual(novBefore.summary);
    // Y no se crea nada después.
    expect((await rec.materializeRecurrences(B, "2027-03-01")).created).toBe(0);
    // Detener otra vez no hace nada; la lista la muestra terminada.
    expect(await rec.stopRecurrence(B, t!.id, "2026-12-01")).toMatchObject({ result: "already_ended" });
    expect((await rec.listRecurrences(B, "2027-03-01"))[0]).toMatchObject({ status: "ended", endMonth: "2026-11", generated: 3 });
  });

  it("detener una que aún no empezó la elimina (no había generado nada)", async () => {
    const r = await fixed(F, "Futuro", 7_000, "2027-02-10", { mode: "forever" });
    expect((await rec.listRecurrences(F, TODAY))[0]?.status).toBe("upcoming");
    expect(await rec.stopRecurrence(F, r.recurrenceId!, TODAY)).toMatchObject({ result: "deleted" });
    expect(await templates(F)).toHaveLength(0);
    // El gasto cargado a mano se queda.
    expect(await items(F)).toHaveLength(1);
  });

  it("los cierres de Caja no se contaminan: lo generado cae en su día, no en el turno que está abierto", async () => {
    // Una repetición que vence el 28; hoy es 15: su created_at es el 28, fuera de un turno que va hasta hoy.
    const rows = (await items(C)).filter((i) => i.name === "Préstamo" && dayOf(i.expenseDate) === "2026-12-28");
    expect(rows).toHaveLength(1);
    const shiftOpened = new Date("2026-12-27T00:00:00Z");
    const shiftUntil = new Date("2026-12-27T23:59:59Z");
    const inShift = await db
      .select({ id: schema.expenseItem.id, createdAt: schema.expenseItem.createdAt, expenseDate: schema.expenseItem.expenseDate })
      .from(schema.expenseItem)
      .where(and(eq(schema.expenseItem.organizationId, C), gte(schema.expenseItem.createdAt, shiftOpened), lte(schema.expenseItem.createdAt, shiftUntil)));
    // Solo cuentan los GENERADOS por la repetición (su created_at es su fecha). Los gastos que la prueba crea a mano llevan la
    // hora real y, si hoy cae dentro de esta ventana fija, también estarían en ella sin que eso signifique nada.
    expect(inShift.filter((i) => i.createdAt.getTime() === i.expenseDate.getTime())).toHaveLength(0);
    // Y es exactamente la hora del gasto, como el filtro de Caja (created_at).
    expect(rows[0]!.createdAt.getTime()).toBe(rows[0]!.expenseDate.getTime());
  });

  it("«Hacer recurrente» sobre un fijo existente; no vale con variables, repetidos ni de otro negocio", async () => {
    const manual = await fixed(D, "Contador", 15_000, "2026-11-04");
    const r = await rec.makeExpenseRecurring(D, manual.id, { mode: "until", untilMonth: "2027-01" }, TODAY);
    expect(r).toMatchObject({ created: 0 });
    expect((await runs(D)).some((x) => x.expenseId === manual.id)).toBe(true);

    expect(await rec.makeExpenseRecurring(D, manual.id, { mode: "forever" }, TODAY).catch((e) => e)).toMatchObject({ code: "already_recurring", status: 409 });
    const variable = await svc.createExpense(D, { name: "Insumos", totalPriceCents: 1_000, expenseDate: "2026-11-04", isFixed: false });
    expect(await rec.makeExpenseRecurring(D, variable.id, { mode: "forever" }, TODAY).catch((e) => e)).toMatchObject({ code: "not_fixed", status: 422 });
    expect(await rec.makeExpenseRecurring(A, manual.id, { mode: "forever" }, TODAY).catch((e) => e)).toMatchObject({ code: "not_found", status: 404 });
    expect(await rec.makeExpenseRecurring(D, manual.id, { mode: "none" }, TODAY).catch((e) => e)).toMatchObject({ code: "invalid_repeat" });
  });

  it("aislamiento: un negocio no ve ni detiene las repeticiones de otro", async () => {
    const [t] = await templates(A);
    expect((await rec.listRecurrences(B)).map((x) => x.id)).not.toContain(t!.id);
    expect(await rec.stopRecurrence(B, t!.id, TODAY).catch((e) => e)).toMatchObject({ code: "not_found", status: 404 });
    expect((await templates(A))[0]?.endMonth).toBeNull();
    // Las plantillas de un negocio no se materializan en otro.
    expect((await items(A)).every((i) => i.organizationId === A)).toBe(true);
  });

  it("la lista de Gastos marca los generados con su plantilla y si se pueden detener", async () => {
    const rep = await svc.getExpensesReport(A, period("2026-11-01", "2026-11-30"));
    const alquiler = rep.items.find((i) => i.name === "Alquiler");
    expect(alquiler?.recurrence).toMatchObject({ endMonth: null });
    expect(alquiler?.recurrence?.id).toBeTruthy();
    const manual = await fixed(A, "Suelto", 1_000, "2026-11-06");
    const rep2 = await svc.getExpensesReport(A, period("2026-11-01", "2026-11-30"));
    expect(rep2.items.find((i) => i.id === manual.id)?.recurrence).toBeNull();
  });

  describe("punto de equilibrio", () => {
    it("mes en curso: cuenta recurrentes y manuales por separado", async () => {
      // A tiene Alquiler (recurrente 80 000) y Suelto (manual 1 000) en noviembre.
      const d = await be.getBreakEven(A, period("2026-11-01", "2026-11-30"), TODAY);
      expect(d.fixedExpenses).toMatchObject({ source: "month", month: "2026-11", count: 2, recurringCount: 1, manualCount: 1, reference: false });
      expect(d.fixedExpensesMonthCents).toBe(81_000);
      expect(d.fixedExpenses.lines.find((l) => l.name === "Alquiler")?.recurring).toBe(true);
      expect(d.fixedExpenses.lines.find((l) => l.name === "Suelto")?.recurring).toBe(false);
    });

    it("mes futuro: proyecta las repeticiones vigentes SIN crear filas", async () => {
      const before = (await items(A)).length;
      const d = await be.getBreakEven(A, period("2026-12-01", "2026-12-31"), TODAY);
      expect(d.fixedExpenses).toMatchObject({ source: "projection", month: "2026-12", recurringCount: 1, manualCount: 0 });
      expect(d.fixedExpensesMonthCents).toBe(80_000);
      expect(d.fixedExpenses.lines[0]).toMatchObject({ name: "Alquiler", projected: true, recurring: true, date: "2026-12-05" });
      expect(d.state).toBe("ok");
      expect(await items(A)).toHaveLength(before); // nada creado
      expect((await runs(A)).some((r) => r.period === "2026-12")).toBe(false);
    });

    it("una repetición que ya terminó no se proyecta a meses posteriores", async () => {
      // C: «Préstamo» termina en 2026-12; «Seguro» sigue.
      const d = await be.getBreakEven(C, period("2027-03-01", "2027-03-31"), TODAY);
      expect(d.fixedExpenses.source).toBe("projection");
      expect(d.fixedExpenses.lines.map((l) => l.name)).toEqual(["Seguro"]);
      expect(d.fixedExpensesMonthCents).toBe(9_000);
    });

    it("sin fijos este mes usa de referencia SOLO lo cargado a mano del mes pasado; lo recurrente terminado no se arrastra", async () => {
      // Negocio nuevo: octubre tiene un fijo manual y uno recurrente que terminó en octubre; noviembre no tiene nada.
      const G = `org_rec_g_${tag}`;
      await db.insert(schema.organization).values({ id: G, name: `Rec G ${tag}`, slug: `rec-g-${tag}` });
      orgs.push(G);
      await fixed(G, "Manual", 10_000, "2026-10-05");
      await fixed(G, "Terminado", 50_000, "2026-10-06", { mode: "until", untilMonth: "2026-10" }, "2026-10-20");
      const d = await be.getBreakEven(G, period("2026-11-01", "2026-11-30"), TODAY);
      expect(d.fixedExpenses).toMatchObject({ source: "reference", month: "2026-10", reference: true, count: 1, recurringCount: 0, manualCount: 1 });
      expect(d.fixedExpensesMonthCents).toBe(10_000);
      expect(d.fixedExpenses.endedRecurrences).toBe(1);
    });

    it("solo había repeticiones terminadas: no hay cuenta ni monto, y lo dice", async () => {
      const H = `org_rec_h_${tag}`;
      await db.insert(schema.organization).values({ id: H, name: `Rec H ${tag}`, slug: `rec-h-${tag}` });
      orgs.push(H);
      await fixed(H, "Terminado", 50_000, "2026-10-06", { mode: "until", untilMonth: "2026-10" }, "2026-10-20");
      const d = await be.getBreakEven(H, period("2026-11-01", "2026-11-30"), TODAY);
      expect(d.state).toBe("no_fixed_costs");
      expect(d.fixedExpensesMonthCents).toBe(0);
      expect(d.monthlyBreakEvenCents).toBeNull();
      expect(d.fixedExpenses).toMatchObject({ count: 0, endedRecurrences: 1 });
    });

    it("el equilibrio sale del total vigente: recurrentes + manuales / margen", async () => {
      const d = await be.getBreakEven(A, period("2026-11-01", "2026-11-30"), TODAY);
      // Sin ventas la comisión es 0 → margen 1.
      expect(d.contributionMargin).toBe(1);
      expect(d.monthlyBreakEvenCents).toBe(81_000);
    });
  });
});
