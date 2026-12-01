import { describe, expect, it } from "vitest";
import { computeBreakEven } from "@/lib/salon/break-even";
import { expenseItemInputSchema } from "@/lib/salon/expenses";
import {
  MAX_AHEAD_MONTHS,
  MAX_BACKFILL_MONTHS,
  addMonths,
  canStopRecurrence,
  conflictsWithNewRecurrence,
  dateInMonth,
  dueMonths,
  isActiveInMonth,
  monthsBetween,
  monthsInRange,
  nameKey,
  projectMonth,
  recurrenceStatus,
  resolveRepeat,
  stopPlan,
} from "@/lib/salon/recurrence";

/**
 * Gastos fijos recurrentes: las reglas puras (vigencia, meses a generar, detener, validación de la repetición, proyección)
 * y cómo el punto de equilibrio dice de dónde salen los gastos. Lo que toca Postgres está en `gastos-recurrentes-live`.
 */

describe("meses", () => {
  it("suma y resta meses, también cruzando de año", () => {
    expect(addMonths("2026-11", 1)).toBe("2026-12");
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-03", 24)).toBe("2028-03");
  });

  it("distancia y rangos de meses (inclusivos)", () => {
    expect(monthsBetween("2026-09", "2026-11")).toBe(2);
    expect(monthsBetween("2026-11", "2026-09")).toBe(-2);
    expect(monthsInRange("2026-11", "2027-02")).toEqual(["2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(monthsInRange("2026-11", "2026-11")).toEqual(["2026-11"]);
    expect(monthsInRange("2026-12", "2026-11")).toEqual([]);
  });

  it("el día de la plantilla se ajusta al último día de un mes más corto", () => {
    expect(dateInMonth("2026-11", 5)).toBe("2026-11-05");
    expect(dateInMonth("2026-11", 31)).toBe("2026-11-30");
    expect(dateInMonth("2027-02", 30)).toBe("2027-02-28");
    expect(dateInMonth("2028-02", 31)).toBe("2028-02-29");
  });
});

describe("vigencia", () => {
  const until = { startMonth: "2026-09", endMonth: "2026-12" };
  const forever = { startMonth: "2026-09", endMonth: null };

  it("con mes final rige de su inicio a ese mes, ambos incluidos", () => {
    expect(isActiveInMonth(until, "2026-08")).toBe(false);
    expect(isActiveInMonth(until, "2026-09")).toBe(true);
    expect(isActiveInMonth(until, "2026-12")).toBe(true);
    expect(isActiveInMonth(until, "2027-01")).toBe(false);
  });

  it("continua rige desde su inicio sin fin", () => {
    expect(isActiveInMonth(forever, "2026-08")).toBe(false);
    expect(isActiveInMonth(forever, "2031-05")).toBe(true);
  });

  it("estado frente al mes en curso", () => {
    expect(recurrenceStatus(until, "2026-08")).toBe("upcoming");
    expect(recurrenceStatus(until, "2026-11")).toBe("active");
    expect(recurrenceStatus(until, "2026-12")).toBe("ending"); // su último mes
    expect(recurrenceStatus(until, "2027-01")).toBe("ended");
    expect(recurrenceStatus(forever, "2040-01")).toBe("active");
  });
});

describe("qué meses se generan", () => {
  const none = new Set<string>();

  it("de su inicio al mes en curso, sin los ya registrados", () => {
    expect(dueMonths({ startMonth: "2026-09", endMonth: null }, "2026-11", new Set(["2026-09"]))).toEqual(["2026-10", "2026-11"]);
    expect(dueMonths({ startMonth: "2026-11", endMonth: null }, "2026-11", none)).toEqual(["2026-11"]);
  });

  it("nunca genera meses futuros, ni antes de empezar", () => {
    expect(dueMonths({ startMonth: "2027-01", endMonth: null }, "2026-11", none)).toEqual([]);
    expect(dueMonths({ startMonth: "2026-11", endMonth: "2027-06" }, "2026-11", new Set(["2026-11"]))).toEqual([]);
  });

  it("con mes final no pasa de él, aunque el mes en curso sea posterior", () => {
    expect(dueMonths({ startMonth: "2026-09", endMonth: "2026-10" }, "2027-02", new Set(["2026-09"]))).toEqual(["2026-10"]);
    expect(dueMonths({ startMonth: "2026-09", endMonth: "2026-10" }, "2027-02", new Set(["2026-09", "2026-10"]))).toEqual([]);
  });

  it("un mes ya registrado (aunque su gasto se haya borrado) no se vuelve a generar", () => {
    const generated = new Set(["2026-09", "2026-10", "2026-11"]);
    expect(dueMonths({ startMonth: "2026-09", endMonth: null }, "2026-11", generated)).toEqual([]);
  });

  it("recupera los meses que se perdieron si la app estuvo apagada", () => {
    expect(dueMonths({ startMonth: "2026-09", endMonth: null }, "2027-01", new Set(["2026-09", "2026-10"]))).toEqual([
      "2026-11",
      "2026-12",
      "2027-01",
    ]);
  });
});

describe("detener", () => {
  it("el fin pasa a ser el mes en curso", () => {
    expect(stopPlan({ startMonth: "2026-09", endMonth: null }, "2026-11")).toEqual({ action: "end", endMonth: "2026-11" });
    expect(stopPlan({ startMonth: "2026-09", endMonth: "2027-06" }, "2026-11")).toEqual({ action: "end", endMonth: "2026-11" });
  });

  it("si ya terminaba este mes o antes no hay nada que hacer", () => {
    expect(stopPlan({ startMonth: "2026-09", endMonth: "2026-11" }, "2026-11")).toEqual({ action: "noop" });
    expect(stopPlan({ startMonth: "2026-09", endMonth: "2026-10" }, "2026-11")).toEqual({ action: "noop" });
  });

  it("una que aún no empezó no generó nada: se elimina", () => {
    expect(stopPlan({ startMonth: "2027-01", endMonth: null }, "2026-11")).toEqual({ action: "delete" });
  });
});

describe("validar la repetición", () => {
  it("este mes o futuro, sin pedir confirmación", () => {
    expect(resolveRepeat({ mode: "forever" }, "2026-11", "2026-11")).toEqual({ ok: true, endMonth: null });
    expect(resolveRepeat({ mode: "until", untilMonth: "2027-03" }, "2026-12", "2026-11")).toEqual({ ok: true, endMonth: "2027-03" });
  });

  it("un mes de inicio pasado exige confirmación explícita", () => {
    const r = resolveRepeat({ mode: "forever" }, "2026-09", "2026-11");
    expect(r).toMatchObject({ ok: false, code: "past_start" });
    expect(resolveRepeat({ mode: "forever", confirmPastStart: true }, "2026-09", "2026-11")).toEqual({ ok: true, endMonth: null });
  });

  it("rechaza un inicio demasiado viejo aunque se confirme", () => {
    const old = addMonths("2026-11", -(MAX_BACKFILL_MONTHS + 1));
    expect(resolveRepeat({ mode: "forever", confirmPastStart: true }, old, "2026-11")).toMatchObject({ ok: false, code: "too_old" });
  });

  it("«hasta el mes» pide el mes, que no sea anterior al inicio ni lejanísimo", () => {
    expect(resolveRepeat({ mode: "until" }, "2026-11", "2026-11")).toMatchObject({ ok: false, code: "bad_until" });
    expect(resolveRepeat({ mode: "until", untilMonth: "2026-10" }, "2026-11", "2026-11")).toMatchObject({ ok: false, code: "bad_until" });
    expect(resolveRepeat({ mode: "until", untilMonth: addMonths("2026-11", MAX_AHEAD_MONTHS + 1) }, "2026-11", "2026-11")).toMatchObject({
      ok: false,
      code: "too_far",
    });
    expect(resolveRepeat({ mode: "until", untilMonth: "2026-11" }, "2026-11", "2026-11")).toEqual({ ok: true, endMonth: "2026-11" });
  });
});

describe("proyección de un mes futuro", () => {
  const rules = [
    { id: "a", name: "Alquiler", totalPriceCents: 80_000, dayOfMonth: 31, startMonth: "2026-09", endMonth: null },
    { id: "b", name: "Préstamo", totalPriceCents: 20_000, dayOfMonth: 10, startMonth: "2026-09", endMonth: "2026-12" },
    { id: "c", name: "Terminado", totalPriceCents: 5_000, dayOfMonth: 1, startMonth: "2026-01", endMonth: "2026-10" },
  ];

  it("solo las que rigen en ese mes, con la fecha que tendrían", () => {
    expect(projectMonth(rules, "2026-12")).toEqual([
      { id: "a", name: "Alquiler", amountCents: 80_000, date: "2026-12-31" },
      { id: "b", name: "Préstamo", amountCents: 20_000, date: "2026-12-10" },
    ]);
  });

  it("las vencidas no se arrastran a meses posteriores", () => {
    expect(projectMonth(rules, "2027-02").map((r) => r.id)).toEqual(["a"]);
    expect(projectMonth(rules, "2027-02")[0]?.date).toBe("2027-02-28");
  });
});

describe("la repetición en el formulario de gastos", () => {
  const base = { name: "Alquiler", totalPriceCents: 80_000, expenseDate: "2026-11-05" };

  it("un gasto fijo puede repetirse continuo o hasta un mes", () => {
    expect(expenseItemInputSchema.safeParse({ ...base, isFixed: true, repeat: { mode: "forever" } }).success).toBe(true);
    expect(expenseItemInputSchema.safeParse({ ...base, isFixed: true, repeat: { mode: "until", untilMonth: "2027-01" } }).success).toBe(true);
    expect(expenseItemInputSchema.safeParse({ ...base, isFixed: true, repeat: { mode: "none" } }).success).toBe(true);
  });

  it("sin repetición el campo queda en null", () => {
    const r = expenseItemInputSchema.parse({ ...base, isFixed: true });
    expect(r.repeat).toBeNull();
  });

  it("un gasto variable no se repite", () => {
    const r = expenseItemInputSchema.safeParse({ ...base, isFixed: false, repeat: { mode: "forever" } });
    expect(r.success).toBe(false);
    // «No se repite» sí vale en cualquiera.
    expect(expenseItemInputSchema.safeParse({ ...base, isFixed: false, repeat: { mode: "none" } }).success).toBe(true);
  });

  it("«hasta el mes» exige el mes y que no sea anterior al del gasto", () => {
    expect(expenseItemInputSchema.safeParse({ ...base, isFixed: true, repeat: { mode: "until" } }).success).toBe(false);
    expect(expenseItemInputSchema.safeParse({ ...base, isFixed: true, repeat: { mode: "until", untilMonth: "2026-10" } }).success).toBe(false);
    expect(expenseItemInputSchema.safeParse({ ...base, isFixed: true, repeat: { mode: "until", untilMonth: "13-2026" } }).success).toBe(false);
  });
});

describe("punto de equilibrio: origen de los fijos con repeticiones", () => {
  const input = {
    from: "2026-12-01",
    to: "2026-12-31",
    today: "2026-11-15",
    weekdays: [0, 1, 2, 3, 4, 5],
    weekdaysSource: "schedule" as const,
    fixedExpensesMonthCents: 100_000,
    usingPreviousMonthFixedExpenses: false,
    commissionRate: 0.4,
    commissionRateSource: "period" as const,
    avgTicketCents: 5_000,
    revenueCents: 0,
  };
  const line = (id: string, extra = {}) => ({ id, name: id, amountCents: 1000, date: "2026-12-05", ...extra });

  it("mes futuro proyectado: lo dice y cuenta recurrentes y manuales", () => {
    const d = computeBreakEven({
      ...input,
      fixedSource: "projection",
      fixedExpenseLines: { lines: [line("a", { recurring: true, projected: true }), line("b")], count: 2, recurringCount: 1, manualCount: 1 },
    });
    expect(d.fixedExpenses).toMatchObject({ source: "projection", month: "2026-12", reference: false, recurringCount: 1, manualCount: 1 });
    expect(d.usingPreviousMonthFixedExpenses).toBe(false);
    expect(d.state).toBe("ok");
  });

  it("referencia del mes anterior: marca la fuente", () => {
    const d = computeBreakEven({ ...input, from: "2026-11-01", to: "2026-11-30", usingPreviousMonthFixedExpenses: true });
    expect(d.fixedExpenses).toMatchObject({ source: "reference", month: "2026-10", reference: true });
  });

  it("sin gastos fijos vigentes no hay cuenta ni monto engañoso, y dice cuántas repeticiones terminaron", () => {
    const d = computeBreakEven({ ...input, fixedExpensesMonthCents: 0, endedRecurrences: 2 });
    expect(d.state).toBe("no_fixed_costs");
    expect(d.monthlyBreakEvenCents).toBeNull();
    expect(d.dailyBreakEvenCents).toBeNull();
    expect(d.fixedExpenses.endedRecurrences).toBe(2);
    expect(d.fixedExpenses.count).toBe(0);
  });

  it("sin datos de origen se comporta como antes (mes en curso, sin recurrentes)", () => {
    const d = computeBreakEven({ ...input });
    expect(d.fixedExpenses).toMatchObject({ source: "month", recurringCount: 0, manualCount: 0, endedRecurrences: 0 });
  });
});

describe("detener: cuándo todavía tiene efecto", () => {
  it("solo si seguiría creando gastos después del mes en curso", () => {
    expect(canStopRecurrence({ startMonth: "2026-09", endMonth: null }, "2026-11")).toBe(true);
    expect(canStopRecurrence({ startMonth: "2026-09", endMonth: "2027-03" }, "2026-11")).toBe(true);
    expect(canStopRecurrence({ startMonth: "2026-09", endMonth: "2026-11" }, "2026-11")).toBe(false); // último mes
    expect(canStopRecurrence({ startMonth: "2026-09", endMonth: "2026-10" }, "2026-11")).toBe(false);
    expect(canStopRecurrence({ startMonth: "2027-01", endMonth: null }, "2026-11")).toBe(true); // aún no empieza
  });

  it("detener una vez la deja en su último mes: ya no se puede detener otra vez", () => {
    const rule = { startMonth: "2026-09", endMonth: null as string | null };
    const plan = stopPlan(rule, "2026-11");
    expect(plan).toEqual({ action: "end", endMonth: "2026-11" });
    const stopped = { ...rule, endMonth: "2026-11" };
    expect(recurrenceStatus(stopped, "2026-11")).toBe("ending");
    expect(canStopRecurrence(stopped, "2026-11")).toBe(false);
    expect(stopPlan(stopped, "2026-11")).toEqual({ action: "noop" });
    expect(recurrenceStatus(stopped, "2026-12")).toBe("ended");
  });
});

describe("nombres de gastos", () => {
  it("la llave ignora mayúsculas y espacios", () => {
    expect(nameKey("  Alquiler   Local ")).toBe(nameKey("alquiler local"));
  });

  it("una repetición vigente choca con una nueva del mismo nombre; una que terminó antes, no", () => {
    expect(conflictsWithNewRecurrence({ endMonth: null }, "2026-11")).toBe(true);
    expect(conflictsWithNewRecurrence({ endMonth: "2027-03" }, "2026-11")).toBe(true);
    expect(conflictsWithNewRecurrence({ endMonth: "2026-11" }, "2026-11")).toBe(true); // mismo mes: serían dos gastos
    expect(conflictsWithNewRecurrence({ endMonth: "2026-11" }, "2026-12")).toBe(false);
    expect(conflictsWithNewRecurrence({ endMonth: "2026-08" }, "2026-11")).toBe(false);
  });
});

describe("editar una fila de repetición: el formulario", () => {
  const base = { name: "Alquiler", totalPriceCents: 80_000, expenseDate: "2026-11-05", isFixed: true };

  it("applyToFollowing es opcional y por defecto falso", () => {
    expect(expenseItemInputSchema.parse(base).applyToFollowing).toBe(false);
    expect(expenseItemInputSchema.parse({ ...base, applyToFollowing: true }).applyToFollowing).toBe(true);
  });
});
