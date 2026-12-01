import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Eliminar la regla de un gasto fijo recurrente contra PostgreSQL REAL (`pnpm test:db`): la plantilla y sus registros
 * mensuales se van, los gastos ya creados se quedan intactos como gastos fijos normales (mismos totales por mes), no se
 * vuelve a crear nada, otro negocio no puede tocarla, y al borrar un gasto de una repetición se informa si la regla sigue
 * activa. Crea sus propias organizaciones y las borra.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("eliminar repeticiones de gastos fijos (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let svc: typeof import("@/server/business/expenses");
  let rec: typeof import("@/server/business/expense-recurrence");
  let resolvePeriod: (typeof import("@/server/analytics/period"))["resolvePeriod"];

  const tag = Date.now().toString(36);
  const orgs = ["a", "b", "c", "d"].map((k) => `org_del_${k}_${tag}`);
  const [A, B, C, D] = orgs as [string, string, string, string];
  const TODAY = "2026-11-15";
  const TZ = "America/Lima";
  const period = (from: string, to: string) => resolvePeriod({ from, to, timezone: TZ });

  type Repeat = Parameters<typeof svc.createExpense>[1]["repeat"];
  const fixed = (org: string, name: string, cents: number, day: string, repeat?: Repeat, today = TODAY) =>
    svc.createExpense(org, { name, totalPriceCents: cents, expenseDate: day, isFixed: true, repeat }, today);
  const items = (org: string) => db.select().from(schema.expenseItem).where(eq(schema.expenseItem.organizationId, org));
  const runs = (org: string) => db.select().from(schema.expenseRecurrenceRun).where(eq(schema.expenseRecurrenceRun.organizationId, org));
  const templates = (org: string) => db.select().from(schema.expenseRecurrence).where(eq(schema.expenseRecurrence.organizationId, org));
  const snapshot = async (org: string) =>
    (await items(org)).map((i) => [i.id, i.name, i.totalPriceCents, i.expenseDate.getTime(), i.createdAt.getTime(), i.isFixed]).sort();

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    svc = await import("@/server/business/expenses");
    rec = await import("@/server/business/expense-recurrence");
    ({ resolvePeriod } = await import("@/server/analytics/period"));
    await db.insert(schema.organization).values(orgs.map((id, i) => ({ id, name: `Del ${i} ${tag}`, slug: `del-${i}-${tag}` })));
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of orgs) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  it("eliminar una repetición vigente borra la regla y sus registros, y deja TODOS los gastos intactos", async () => {
    await fixed(A, "Alquiler", 80_000, "2026-09-05", { mode: "forever", confirmPastStart: true });
    const [t] = await templates(A);
    expect(await items(A)).toHaveLength(3); // sept, oct, nov
    expect(await runs(A)).toHaveLength(3);

    const before = await snapshot(A);
    const sep = await svc.getExpensesReport(A, period("2026-09-01", "2026-09-30"), {}, TODAY);
    const oct = await svc.getExpensesReport(A, period("2026-10-01", "2026-10-31"), {}, TODAY);
    const nov = await svc.getExpensesReport(A, period("2026-11-01", "2026-11-30"), {}, TODAY);

    const out = await rec.deleteRecurrence(A, t!.id);
    expect(out).toEqual({ deleted: true, name: "Alquiler", keptExpenses: 3 });
    expect(await templates(A)).toHaveLength(0);
    expect(await runs(A)).toHaveLength(0); // ON DELETE CASCADE

    // Los gastos son exactamente los mismos (ni una fila, monto, fecha ni created_at cambió) y siguen siendo fijos.
    expect(await snapshot(A)).toEqual(before);
    // Los totales de cada mes (y por tanto Caja y las ganancias) no cambian.
    expect((await svc.getExpensesReport(A, period("2026-09-01", "2026-09-30"), {}, TODAY)).summary).toEqual(sep.summary);
    expect((await svc.getExpensesReport(A, period("2026-10-01", "2026-10-31"), {}, TODAY)).summary).toEqual(oct.summary);
    const novAfter = await svc.getExpensesReport(A, period("2026-11-01", "2026-11-30"), {}, TODAY);
    expect(novAfter.summary).toEqual(nov.summary);
    // Ya no son «recurrentes».
    expect(novAfter.items.every((i) => i.recurrence === null && i.isFixed)).toBe(true);
  });

  it("después no se crea nada más, ni se regenera un mes", async () => {
    expect((await rec.materializeRecurrences(A, "2027-03-10")).created).toBe(0);
    expect(await items(A)).toHaveLength(3);
    expect(await rec.listRecurrences(A, TODAY)).toEqual([]);
  });

  it("se puede crear de nuevo una repetición con ese nombre (ya no hay conflicto) y adopta lo existente", async () => {
    const nov = (await items(A)).find((i) => i.expenseDate.toISOString().startsWith("2026-11"))!;
    const r = await rec.makeExpenseRecurring(A, nov.id, { mode: "forever" }, TODAY);
    expect(r.recurrenceId).toBeTruthy();
    expect(await items(A)).toHaveLength(3);
  });

  it("también se elimina una que está en su último mes o ya terminó", async () => {
    const ending = await fixed(B, "Seguro", 9_000, "2026-11-03", { mode: "forever" });
    await rec.stopRecurrence(B, ending.recurrenceId!, TODAY); // último mes: noviembre
    const finished = await fixed(B, "Préstamo", 30_000, "2026-10-10", { mode: "until", untilMonth: "2026-10" }, "2026-10-20");
    const statuses = Object.fromEntries((await rec.listRecurrences(B, TODAY)).map((r) => [r.name, r.status]));
    expect(statuses).toEqual({ Seguro: "ending", Préstamo: "ended" });

    const before = await snapshot(B);
    await expect(rec.deleteRecurrence(B, ending.recurrenceId!)).resolves.toMatchObject({ deleted: true, keptExpenses: 1 });
    await expect(rec.deleteRecurrence(B, finished.recurrenceId!)).resolves.toMatchObject({ deleted: true, keptExpenses: 1 });
    expect(await templates(B)).toHaveLength(0);
    expect(await snapshot(B)).toEqual(before);
  });

  it("una repetición que no existe o es de otro negocio → 404 y no se toca nada", async () => {
    const r = await fixed(C, "Contador", 15_000, "2026-11-04", { mode: "forever" });
    expect(await rec.deleteRecurrence(A, r.recurrenceId!).catch((e) => e)).toMatchObject({ code: "not_found", status: 404 });
    expect(await rec.deleteRecurrence(C, "exr_no_existe").catch((e) => e)).toMatchObject({ code: "not_found", status: 404 });
    expect(await templates(C)).toHaveLength(1);
    expect(await runs(C)).toHaveLength(1);
    // Borrar dos veces: la segunda ya no existe.
    await rec.deleteRecurrence(C, r.recurrenceId!);
    expect(await rec.deleteRecurrence(C, r.recurrenceId!).catch((e) => e)).toMatchObject({ code: "not_found" });
  });

  describe("borrar un gasto que venía de una repetición", () => {
    it("avisa que la regla sigue activa (se creará de nuevo el mes que viene) y el mes borrado no se regenera", async () => {
      const r = await fixed(D, "Internet", 12_000, "2026-11-08", { mode: "forever" });
      const out = await svc.deleteExpense(D, r.id, TODAY);
      expect(out.recurrence).toEqual({ id: r.recurrenceId, name: "Internet", endMonth: null, canStop: true });
      expect(await items(D)).toHaveLength(0);
      // El registro del mes se queda: hoy no se regenera, pero diciembre sí se creará.
      expect((await runs(D))[0]?.expenseId).toBeNull();
      expect((await rec.materializeRecurrences(D, TODAY)).created).toBe(0);
      expect((await rec.materializeRecurrences(D, "2026-12-02")).created).toBe(1);
      // La regla puede eliminarse después (keptExpenses cuenta solo los gastos que existen).
      expect(await rec.deleteRecurrence(D, r.recurrenceId!)).toMatchObject({ keptExpenses: 1 });
    });

    it("si la repetición ya no crea más gastos, no ofrece nada (canStop = false)", async () => {
      const r = await fixed(D, "Seguro", 9_000, "2026-11-03", { mode: "until", untilMonth: "2026-11" });
      const out = await svc.deleteExpense(D, r.id, TODAY);
      expect(out.recurrence).toMatchObject({ name: "Seguro", endMonth: "2026-11", canStop: false });
    });

    it("un gasto que no venía de una repetición no trae aviso; uno ajeno o inexistente → 404", async () => {
      const m = await fixed(D, "Suelto", 500, "2026-11-06");
      expect(await svc.deleteExpense(D, m.id, TODAY)).toEqual({ recurrence: null });
      expect(await svc.deleteExpense(D, m.id, TODAY).catch((e) => e)).toMatchObject({ code: "not_found", status: 404 });
      const other = await fixed(C, "Ajeno", 500, "2026-11-06");
      expect(await svc.deleteExpense(D, other.id, TODAY).catch((e) => e)).toMatchObject({ code: "not_found" });
      expect((await items(C)).some((i) => i.id === other.id)).toBe(true); // el de C sigue ahí
    });
  });
});
