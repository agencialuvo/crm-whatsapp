import { describe, expect, it } from "vitest";
import { computeBreakEven, expensesSplit } from "@/lib/salon/break-even";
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
