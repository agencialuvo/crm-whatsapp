import { describe, expect, it } from "vitest";
import { computeBreakEven, expensesSplit } from "@/lib/salon/break-even";
import { readBreakEven } from "@/lib/salon/break-even-view";
import { lossComparison } from "@/components/negocio/dashboard-funnel";
import { comparisonVersus, isPartialMonthRange } from "@/lib/salon/comparison-label";
import { dashboardPresets } from "@/lib/salon/period-presets";

/**
 * Punto de equilibrio frente a los gastos VARIABLES del mes y el atajo «Ayer» del Panel. La base de la cuenta son
 * solo los fijos; los variables se informan aparte y nunca mueven la meta ni el margen.
 */

const base = {
  from: "2026-11-01",
  to: "2026-11-30",
  today: "2026-11-30",
  weekdays: [0, 1, 2, 3, 4, 5],
  weekdaysSource: "schedule" as const,
  fixedExpensesMonthCents: 300_000,
  usingPreviousMonthFixedExpenses: false,
  commissionRate: 0.4,
  commissionRateSource: "period" as const,
  avgTicketCents: 5_000,
  revenueCents: 0,
};

describe("punto de equilibrio y gastos variables", () => {
  const withVars = {
    ...base,
    operatingExpenses: { month: expensesSplit(300_000, 12_000, 3), range: expensesSplit(300_000, 12_000, 3) },
  };

  it("los variables registrados no cambian la meta, el margen ni el avance", () => {
    const sin = computeBreakEven(base);
    const con = computeBreakEven(withVars);
    expect(con.monthlyBreakEvenCents).toBe(sin.monthlyBreakEvenCents);
    expect(con.monthlyBreakEvenCents).toBe(500_000); // 300 000 ÷ 0,6
    expect(con.dailyBreakEvenCents).toBe(sin.dailyBreakEvenCents);
    expect(con.contributionMargin).toBe(sin.contributionMargin);
    expect(con.rangeBreakEvenCents).toBe(sin.rangeBreakEvenCents);
  });

  it("la cobertura con variables = (fijos + variables del mes) ÷ el MISMO margen, solo como referencia", () => {
    const d = computeBreakEven(withVars);
    expect(d.operatingExpenses.withVariablesMonthlyCents).toBe(520_000); // 312 000 ÷ 0,6
    expect(d.operatingExpenses.month).toEqual({ fixedCents: 300_000, variableCents: 12_000, variableCount: 3, totalCents: 312_000 });
  });

  it("sin variables, o sin cuenta válida, no hay cobertura extra", () => {
    expect(computeBreakEven(base).operatingExpenses).toEqual({
      month: { fixedCents: 0, variableCents: 0, variableCount: 0, totalCents: 0 },
      range: { fixedCents: 0, variableCents: 0, variableCount: 0, totalCents: 0 },
      withVariablesMonthlyCents: null,
    });
    expect(computeBreakEven({ ...withVars, fixedExpensesMonthCents: 0 }).operatingExpenses.withVariablesMonthlyCents).toBeNull();
    expect(computeBreakEven({ ...withVars, commissionRate: 1 }).operatingExpenses.withVariablesMonthlyCents).toBeNull();
  });

  it("con un rango parcial, el rango (Gastos operativos) y el mes se informan por separado", () => {
    const d = computeBreakEven({
      ...base,
      from: "2026-11-29",
      to: "2026-11-29",
      operatingExpenses: { month: expensesSplit(300_000, 12_000, 3), range: expensesSplit(0, 2_500, 1) },
    });
    expect(d.coversWholeMonth).toBe(false);
    expect(d.operatingExpenses.range.totalCents).toBe(2_500);
    expect(d.fixedExpensesMonthCents).toBe(300_000);
  });
});

describe("atajo «Ayer» del Panel", () => {
  it("es el día anterior al hoy del negocio, desde y hasta ese mismo día; «Este mes» sigue igual", () => {
    const p = dashboardPresets("2026-12-03", { yesterday: true });
    expect(p.map((x) => x.label)).toEqual(["Hoy", "Ayer", "Esta semana", "Este mes", "Mes pasado"]);
    expect(p.find((x) => x.label === "Ayer")?.range).toEqual({ from: "2026-12-02", to: "2026-12-02" });
    expect(p.find((x) => x.label === "Este mes")?.range).toEqual({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("cruza el mes y el año", () => {
    const p = dashboardPresets("2027-01-01", { yesterday: true });
    expect(p.find((x) => x.label === "Ayer")?.range).toEqual({ from: "2026-12-31", to: "2026-12-31" });
  });

  it("sin la opción (Clientes) no aparece", () => {
    expect(dashboardPresets("2026-12-03").some((x) => x.label === "Ayer")).toBe(false);
  });
});

describe("Panel: «Este mes» hasta hoy y «Mes completo»", () => {
  it("con monthToDate «Este mes» va del 1 a hoy y «Mes completo» al último día", () => {
    const p = dashboardPresets("2026-12-03", { yesterday: true, monthToDate: true });
    expect(p.map((x) => x.label)).toEqual(["Hoy", "Ayer", "Esta semana", "Este mes", "Mes completo", "Mes pasado"]);
    expect(p.find((x) => x.label === "Este mes")?.range).toEqual({ from: "2026-12-01", to: "2026-12-03" });
    expect(p.find((x) => x.label === "Mes completo")?.range).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(p.find((x) => x.label === "Mes pasado")?.range).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("febrero bisiesto y fin de mes", () => {
    const p = dashboardPresets("2028-02-10", { monthToDate: true });
    expect(p.find((x) => x.label === "Mes completo")?.range).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });

  it("sin monthToDate (Clientes) «Este mes» sigue siendo el mes entero y no hay «Mes completo»", () => {
    const p = dashboardPresets("2026-12-03");
    expect(p.find((x) => x.label === "Este mes")?.range).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(p.some((x) => x.label === "Mes completo")).toBe(false);
  });
});

describe("etiqueta de comparación", () => {
  it("tramo parcial dice con qué tramo se compara; el mes entero, «mes anterior»", () => {
    expect(comparisonVersus({ kind: "month", from: "2026-11-01", to: "2026-11-07" })).toBe("vs. 1–7 nov");
    expect(comparisonVersus({ kind: "month", from: "2026-11-01", to: "2026-11-30" })).toBe("vs. mes anterior");
    expect(comparisonVersus({ kind: "previous", from: "2026-11-24", to: "2026-11-30" })).toBe("vs. 24–30 nov");
    expect(comparisonVersus({ kind: "previous", from: "2026-11-30", to: "2026-12-06" })).toBe("vs. 30 nov–6 dic");
    expect(comparisonVersus({ kind: "previous", from: "2026-12-02", to: "2026-12-02" })).toBe("vs. 2 dic");
  });

  it("lectura del equilibrio en un tramo: «Buen ritmo al 07/12» y avance del mes", () => {
    const d = computeBreakEven({
      from: "2026-12-01",
      to: "2026-12-07",
      today: "2026-12-07",
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      weekdaysSource: "schedule",
      fixedExpensesMonthCents: 310_000,
      usingPreviousMonthFixedExpenses: false,
      commissionRate: 0,
      commissionRateSource: "none",
      avgTicketCents: 10_000,
      revenueCents: 80_000,
    });
    const r = readBreakEven(d, { from: "2026-12-01", to: "2026-12-07" });
    expect(r?.label).toBe("Buen ritmo al 07/12");
    expect(r?.paceOnly).toBe(true);
    expect(r?.monthPercent).toBe(26);
    expect(r?.monthRemainingCents).toBe(230_000);
    // El mes entero conserva su etiqueta de siempre.
    const full = computeBreakEven({ ...{ from: "2026-12-01", to: "2026-12-31", today: "2026-12-07" }, weekdays: [0, 1, 2, 3, 4, 5, 6], weekdaysSource: "schedule", fixedExpensesMonthCents: 310_000, usingPreviousMonthFixedExpenses: false, commissionRate: 0, commissionRateSource: "none", avgTicketCents: null, revenueCents: 400_000 });
    expect(readBreakEven(full, { from: "2026-12-01", to: "2026-12-31" })?.label).toBe("Alcanzado");
  });

  it("pérdida frente a la referencia", () => {
    expect(lossComparison(-170_100, -300_000, "PEN")).toMatch(/menor/);
    expect(lossComparison(-300_000, -170_100, "PEN")).toMatch(/mayor/);
    expect(lossComparison(-100, 5_000, "PEN")).toMatch(/no había pérdida/);
    expect(lossComparison(100, -5_000, "PEN")).toBeNull();
  });

  it("detecta el mes en curso parcial", () => {
    expect(isPartialMonthRange({ from: "2026-12-01", to: "2026-12-03" })).toBe(true);
    expect(isPartialMonthRange({ from: "2026-12-01", to: "2026-12-31" })).toBe(false);
    expect(isPartialMonthRange({ from: "2026-12-02", to: "2026-12-03" })).toBe(false);
  });

  it("el punto de equilibrio de un tramo mide contra los días transcurridos, no contra el mes", () => {
    const d = computeBreakEven({
      from: "2026-12-01",
      to: "2026-12-10",
      today: "2026-12-10",
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      weekdaysSource: "schedule",
      fixedExpensesMonthCents: 310_000,
      usingPreviousMonthFixedExpenses: false,
      commissionRate: 0,
      commissionRateSource: "none",
      avgTicketCents: 10_000,
      revenueCents: 100_000,
    });
    expect(d.dailyBreakEvenCents).toBe(10_000);
    expect(d.rangeBreakEvenCents).toBe(100_000);
    expect(d.coveredPercent).toBe(100);
    expect(d.coversWholeMonth).toBe(false);
  });
});
