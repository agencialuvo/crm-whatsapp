import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Correcciones de gastos fijos recurrentes contra PostgreSQL REAL (`pnpm test:db`): el estado «último mes» y detener, que no
 * se creen repeticiones con el mismo nombre, que un mes ya cargado a mano se adopte en vez de duplicarse, que «Copiar
 * fijos» no ofrezca lo que se crea solo, y editar una fila de repetición (no cambiar de mes, aplicar a los meses siguientes
 * sin tocar lo ya creado). Crea sus propias organizaciones y las borra.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

describe.skipIf(!live)("gastos recurrentes: correcciones (Postgres real)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let svc: typeof import("@/server/business/expenses");
  let rec: typeof import("@/server/business/expense-recurrence");
  let resolvePeriod: (typeof import("@/server/analytics/period"))["resolvePeriod"];

  const tag = Date.now().toString(36);
  const orgs = ["a", "b", "c", "d", "e"].map((k) => `org_cor_${k}_${tag}`);
  const [A, B, C, D, E] = orgs as [string, string, string, string, string];
  const TODAY = "2026-11-15";
  const TZ = "America/Lima";
  const period = (from: string, to: string) => resolvePeriod({ from, to, timezone: TZ });
  const dayOf = (d: Date) => d.toISOString().slice(0, 10);

  type Repeat = Parameters<typeof svc.createExpense>[1]["repeat"];
  const fixed = (org: string, name: string, cents: number, day: string, repeat?: Repeat, today = TODAY) =>
    svc.createExpense(org, { name, totalPriceCents: cents, expenseDate: day, isFixed: true, repeat }, today);
  const items = (org: string) => db.select().from(schema.expenseItem).where(eq(schema.expenseItem.organizationId, org));
  const runs = (org: string) => db.select().from(schema.expenseRecurrenceRun).where(eq(schema.expenseRecurrenceRun.organizationId, org));
  const templates = (org: string) => db.select().from(schema.expenseRecurrence).where(eq(schema.expenseRecurrence.organizationId, org));
  const edit = (org: string, id: string, patch: Record<string, unknown>, today = TODAY) =>
    svc.updateExpense(org, id, { name: "Alquiler", totalPriceCents: 80_000, expenseDate: "2026-11-05", isFixed: true, ...patch }, today);

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    svc = await import("@/server/business/expenses");
    rec = await import("@/server/business/expense-recurrence");
    ({ resolvePeriod } = await import("@/server/analytics/period"));
    await db.insert(schema.organization).values(orgs.map((id, i) => ({ id, name: `Cor ${i} ${tag}`, slug: `cor-${i}-${tag}` })));
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of orgs) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  describe("detener y el último mes", () => {
    it("tras detener, la repetición queda «terminando»: la fila y la lista ya no ofrecen detenerla", async () => {
      const r = await fixed(A, "Alquiler", 80_000, "2026-11-05", { mode: "forever" });
      const before = await svc.getExpensesReport(A, period("2026-11-01", "2026-11-30"), {}, TODAY);
      expect(before.items[0]?.recurrence).toMatchObject({ canStop: true, ending: false });
      expect((await rec.listRecurrences(A, TODAY))[0]).toMatchObject({ status: "active" });

      expect(await rec.stopRecurrence(A, r.recurrenceId!, TODAY)).toEqual({ result: "ended", endMonth: "2026-11" });

      const after = await svc.getExpensesReport(A, period("2026-11-01", "2026-11-30"), {}, TODAY);
      expect(after.items[0]?.recurrence).toMatchObject({ canStop: false, ending: true, endMonth: "2026-11" });
      expect((await rec.listRecurrences(A, TODAY))[0]).toMatchObject({ status: "ending", endMonth: "2026-11" });
      // El gasto de este mes se queda; detener otra vez no tiene efecto.
      expect(await items(A)).toHaveLength(1);
      expect(await rec.stopRecurrence(A, r.recurrenceId!, TODAY)).toMatchObject({ result: "already_ended" });
      // Al mes siguiente ya es una repetición terminada y no crea nada.
      expect((await rec.listRecurrences(A, "2026-12-02"))[0]?.status).toBe("ended");
      expect((await rec.materializeRecurrences(A, "2026-12-02")).created).toBe(0);
    });

    it("«hasta el mes» que coincide con el mes en curso también es su último mes", async () => {
      await fixed(B, "Préstamo", 30_000, "2026-11-10", { mode: "until", untilMonth: "2026-11" });
      const rep = await svc.getExpensesReport(B, period("2026-11-01", "2026-11-30"), {}, TODAY);
      expect(rep.items[0]?.recurrence).toMatchObject({ canStop: false, ending: true });
    });
  });

  describe("sin repeticiones duplicadas", () => {
    it("crear otra repetición con el mismo nombre (aunque cambien mayúsculas o espacios) → 409 y no crea nada", async () => {
      await fixed(C, "Alquiler", 80_000, "2026-11-05", { mode: "forever" });
      const items0 = (await items(C)).length;
      const templates0 = (await templates(C)).length;
      const err = await fixed(C, "  ALQUILER ", 90_000, "2026-11-06", { mode: "forever" }).catch((e) => e);
      expect(err).toMatchObject({ code: "recurrence_exists", status: 409 });
      expect(String(err.message)).toContain("Alquiler");
      // Ni el gasto ni la plantilla: se revierte todo.
      expect(await items(C)).toHaveLength(items0);
      expect(await templates(C)).toHaveLength(templates0);
    });

    it("«Hacer recurrente» sobre otra fila del mismo nombre → 409; un nombre distinto sí vale", async () => {
      const other = await fixed(C, "alquiler", 80_000, "2026-10-05"); // manual, sin repetir
      expect(await rec.makeExpenseRecurring(C, other.id, { mode: "forever", confirmPastStart: true }, TODAY).catch((e) => e)).toMatchObject({
        code: "recurrence_exists",
        status: 409,
      });
      const luz = await fixed(C, "Luz", 4_000, "2026-11-04");
      await expect(rec.makeExpenseRecurring(C, luz.id, { mode: "forever" }, TODAY)).resolves.toMatchObject({ recurrenceId: expect.any(String) });
    });

    it("tras detenerla se puede crear otra del mismo nombre que empiece DESPUÉS de su último mes, no antes", async () => {
      const first = await fixed(D, "Seguro", 9_000, "2026-11-03", { mode: "forever" });
      await rec.stopRecurrence(D, first.recurrenceId!, TODAY); // último mes: noviembre
      expect(await fixed(D, "Seguro", 9_500, "2026-11-20", { mode: "forever" }).catch((e) => e)).toMatchObject({ code: "recurrence_exists" });
      const next = await fixed(D, "Seguro", 9_500, "2026-12-03", { mode: "forever" });
      expect(next.recurrenceId).toBeTruthy();
    });

    it("la lista avisa «nombre repetido» si ya hay dos vigentes con el mismo nombre (datos antiguos)", async () => {
      // Como las que ya existen en tu base: se insertan directo, saltándose la validación nueva.
      const base = { organizationId: E, name: "Internet", totalPriceCents: 12_000, dayOfMonth: 8, startMonth: "2026-11", endMonth: null };
      await db.insert(schema.expenseRecurrence).values([
        { id: `exr_dup1_${tag}`, ...base },
        { id: `exr_dup2_${tag}`, ...base, name: "internet " },
        { id: `exr_ok_${tag}`, ...base, name: "Agua" },
      ]);
      const list = await rec.listRecurrences(E, TODAY);
      expect(list.filter((r) => r.duplicateName).map((r) => r.id).sort()).toEqual([`exr_dup1_${tag}`, `exr_dup2_${tag}`]);
      expect(list.find((r) => r.name === "Agua")?.duplicateName).toBe(false);
      // Si se detiene una, la otra deja de estar repetida.
      await rec.stopRecurrence(E, `exr_dup2_${tag}`, TODAY);
      const after = await rec.listRecurrences(E, TODAY);
      expect(after.some((r) => r.duplicateName)).toBe(false);
    });
  });

  describe("adoptar lo ya cargado a mano", () => {
    it("hacer recurrente un mes viejo enlaza los meses ya escritos en vez de duplicarlos", async () => {
      const TODAY2 = "2026-12-20";
      const oct = await fixed(D, "Gimnasio", 6_000, "2026-10-10");
      const nov = await fixed(D, "gimnasio", 6_000, "2026-11-10");
      const dec = await fixed(D, "Gimnasio", 6_500, "2026-12-10", undefined, TODAY2);
      const before = (await items(D)).length;

      const r = await rec.makeExpenseRecurring(D, oct.id, { mode: "forever", confirmPastStart: true }, TODAY2);
      expect(r.created).toBe(0); // no se creó ninguna fila
      expect(await items(D)).toHaveLength(before);
      const linked = (await runs(D)).filter((x) => x.recurrenceId === r.recurrenceId).sort((a, b) => a.period.localeCompare(b.period));
      expect(linked.map((x) => [x.period, x.expenseId])).toEqual([
        ["2026-10", oct.id],
        ["2026-11", nov.id],
        ["2026-12", dec.id],
      ]);
      // Los gastos adoptados conservan su monto.
      expect((await items(D)).find((i) => i.id === dec.id)?.totalPriceCents).toBe(6_500);
    });

    it("un mes SIN gasto cargado sí se crea, y uno de otro nombre no se adopta", async () => {
      const oct = await fixed(E, "Software", 2_000, "2026-10-04");
      await fixed(E, "Otro nombre", 1_000, "2026-11-04");
      const r = await rec.makeExpenseRecurring(E, oct.id, { mode: "forever", confirmPastStart: true }, TODAY);
      expect(r.created).toBe(1); // noviembre
      const nov = (await items(E)).filter((i) => dayOf(i.expenseDate).startsWith("2026-11") && i.name === "Software");
      expect(nov).toHaveLength(1);
      expect((await items(E)).filter((i) => i.name === "Otro nombre")).toHaveLength(1);
    });
  });

  describe("«Copiar fijos del mes anterior»", () => {
    it("lo que viene de una repetición vigente se marca «se crea sola» y no se puede copiar", async () => {
      const F = `org_cor_f_${tag}`;
      await db.insert(schema.organization).values({ id: F, name: `Cor F ${tag}`, slug: `cor-f-${tag}` });
      orgs.push(F);
      await fixed(F, "Alquiler", 80_000, "2026-10-05", { mode: "forever", confirmPastStart: true }, "2026-10-20");
      await fixed(F, "Contador", 15_000, "2026-10-07"); // manual
      await fixed(F, "Terminado", 7_000, "2026-10-08", { mode: "until", untilMonth: "2026-10" }, "2026-10-20");
      await rec.materializeRecurrences(F, TODAY); // crea el Alquiler de noviembre

      const p = await svc.previewFixedCarryOver(F, TODAY);
      const by = (n: string) => p.items.find((i) => i.name === n)!;
      expect(by("Alquiler").autoCreated).toBe(true);
      expect(by("Contador").autoCreated).toBe(false);
      expect(by("Terminado").autoCreated).toBe(false); // ya terminó: no se crea sola

      const before = (await items(F)).length;
      const err = await svc.copyFixedExpenses(F, { items: [{ sourceId: by("Alquiler").sourceId, totalPriceCents: 80_000 }], confirmDuplicates: true }, TODAY).catch((e) => e);
      expect(err).toMatchObject({ code: "auto_created", status: 409 });
      expect(await items(F)).toHaveLength(before);

      const ok = await svc.copyFixedExpenses(F, { items: [{ sourceId: by("Contador").sourceId, totalPriceCents: 15_000 }] }, TODAY);
      expect(ok.created).toBe(1);
    });
  });

  describe("editar un gasto que viene de una repetición", () => {
    let G = "";
    let rule = "";
    let nov = "";

    beforeAll(async () => {
      G = `org_cor_g_${tag}`;
      await db.insert(schema.organization).values({ id: G, name: `Cor G ${tag}`, slug: `cor-g-${tag}` });
      orgs.push(G);
      const r = await fixed(G, "Alquiler", 80_000, "2026-11-05", { mode: "forever" });
      rule = r.recurrenceId!;
      nov = r.id;
    });

    it("cambiar el día dentro del mes vale; cambiarlo a otro mes → 409 y no se cambia nada", async () => {
      await edit(G, nov, { expenseDate: "2026-11-12" });
      expect(dayOf((await items(G)).find((i) => i.id === nov)!.expenseDate)).toBe("2026-11-12");

      for (const date of ["2026-12-12", "2026-10-12"]) {
        const err = await edit(G, nov, { expenseDate: date }).catch((e) => e);
        expect(err).toMatchObject({ code: "recurrence_month_change", status: 409 });
      }
      expect(dayOf((await items(G)).find((i) => i.id === nov)!.expenseDate)).toBe("2026-11-12");
    });

    it("sin la casilla, la plantilla no cambia: el mes siguiente sale con los datos de siempre", async () => {
      await edit(G, nov, { totalPriceCents: 95_000, expenseDate: "2026-11-12" });
      const [t] = await templates(G);
      expect(t).toMatchObject({ totalPriceCents: 80_000, dayOfMonth: 5, name: "Alquiler" });
    });

    it("con «aplicar a los meses siguientes» actualiza la plantilla, sin tocar los gastos ya creados", async () => {
      const d = await fixed(G, "Antes", 1_000, "2026-10-01"); // otra fila cualquiera (manual): no debe cambiar
      const novBefore = (await items(G)).filter((i) => i.id !== nov).map((i) => [i.id, i.totalPriceCents, i.expenseDate.getTime()]).sort();
      await edit(G, nov, { name: "Alquiler local", totalPriceCents: 95_000, expenseDate: "2026-11-20", notes: "Subió", applyToFollowing: true });

      const [t] = await templates(G);
      expect(t).toMatchObject({ name: "Alquiler local", totalPriceCents: 95_000, dayOfMonth: 20, notes: "Subió" });
      // Los demás gastos no cambian.
      expect((await items(G)).filter((i) => i.id !== nov).map((i) => [i.id, i.totalPriceCents, i.expenseDate.getTime()]).sort()).toEqual(novBefore);
      expect(d.id).toBeTruthy();
      // Diciembre sale con lo nuevo.
      expect((await rec.materializeRecurrences(G, "2026-12-02")).created).toBe(1);
      const dec = (await items(G)).find((i) => dayOf(i.expenseDate).startsWith("2026-12"))!;
      expect(dec).toMatchObject({ name: "Alquiler local", totalPriceCents: 95_000, notes: "Subió" });
      expect(dayOf(dec.expenseDate)).toBe("2026-12-20");
    });

    it("renombrar a un nombre de OTRA repetición vigente → 409", async () => {
      await fixed(G, "Luz", 4_000, "2026-11-03", { mode: "forever" });
      const err = await edit(G, nov, { name: "luz", expenseDate: "2026-11-20", applyToFollowing: true }).catch((e) => e);
      expect(err).toMatchObject({ code: "recurrence_exists", status: 409 });
    });

    it("una fila de repetición no puede dejar de ser fija", async () => {
      const err = await edit(G, nov, { isFixed: false, expenseDate: "2026-11-20" }).catch((e) => e);
      expect(err).toMatchObject({ code: "recurrence_not_fixed", status: 422 });
    });

    it("si la repetición ya está en su último mes, la casilla no cambia nada (no hay meses siguientes)", async () => {
      await rec.stopRecurrence(G, rule, TODAY);
      await edit(G, nov, { name: "Alquiler local", totalPriceCents: 1, expenseDate: "2026-11-20", applyToFollowing: true });
      const t = (await templates(G)).find((x) => x.id === rule);
      expect(t).toMatchObject({ totalPriceCents: 95_000, name: "Alquiler local" }); // la plantilla no cambió
      // La fila de este mes sí se edita.
      expect((await items(G)).find((i) => i.id === nov)?.totalPriceCents).toBe(1);
    });

    it("un gasto normal se puede cambiar de fecha (también de mes) y la lista del mes nuevo lo muestra", async () => {
      const m = await fixed(G, "Suelto", 500, "2026-11-06");
      await edit(G, m.id, { name: "Suelto", totalPriceCents: 500, expenseDate: "2026-12-14" });
      expect((await svc.getExpensesReport(G, period("2026-11-01", "2026-11-30"))).items.some((i) => i.id === m.id)).toBe(false);
      const dec = await svc.getExpensesReport(G, period("2026-12-01", "2026-12-31"));
      expect(dec.items.find((i) => i.id === m.id)).toMatchObject({ expenseDate: "2026-12-14", recurrence: null });
    });
  });
});
