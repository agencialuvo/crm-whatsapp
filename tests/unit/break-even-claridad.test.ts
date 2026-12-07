import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BreakEvenCard } from "@/components/negocio/dashboard-break-even";
import { COPY_FIXED_HREF, computeBreakEven, expensesSplit, isSparseFixed, SPARSE_FIXED_RATIO } from "@/lib/salon/break-even";

/**
 * Punto de equilibrio — ajustes de criterio y presentación: mes de la cuenta, rangos que cruzan de mes, aviso de fijos
 * escasos (sin cambiar la base), respaldo con el mes nombrado, enlace a «Copiar fijos» y la referencia con variables.
 */

const base = {
  from: "2026-12-01",
  to: "2026-12-31",
  today: "2026-12-07",
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  weekdaysSource: "schedule" as const,
  fixedExpensesMonthCents: 310_000,
  usingPreviousMonthFixedExpenses: false,
  commissionRate: 0,
  commissionRateSource: "period" as const,
  avgTicketCents: 10_000,
  revenueCents: 80_000,
};

const html = (d: ReturnType<typeof computeBreakEven>, range = { from: base.from, to: base.to }) =>
  renderToStaticMarkup(createElement(BreakEvenCard, { data: d, currency: "PEN", loading: false, filtersActive: false, range })).replace(/ /g, " ");

describe("cuentas: mes de la cuenta y rangos que cruzan", () => {
  it("monthKind compara el mes del último día con hoy", () => {
    expect(computeBreakEven(base).monthKind).toBe("current");
    expect(computeBreakEven({ ...base, from: "2026-11-01", to: "2026-11-30" }).monthKind).toBe("past");
    expect(computeBreakEven({ ...base, from: "2027-01-01", to: "2027-01-31" }).monthKind).toBe("future");
  });

  it("crossesMonths solo cuando el rango empieza y termina en meses distintos; el mes es el del final", () => {
    const c = computeBreakEven({ ...base, from: "2026-11-28", to: "2026-12-03" });
    expect(c.crossesMonths).toBe(true);
    expect(c.month).toBe("2026-12");
    expect(computeBreakEven(base).crossesMonths).toBe(false);
    expect(computeBreakEven({ ...base, from: "2026-12-02", to: "2026-12-02" }).crossesMonths).toBe(false);
  });

  it("la meta depende solo de fijos y margen: el rango no la mueve", () => {
    const mes = computeBreakEven(base);
    const dia = computeBreakEven({ ...base, from: "2026-12-07", to: "2026-12-07" });
    expect(dia.monthlyBreakEvenCents).toBe(mes.monthlyBreakEvenCents);
    expect(dia.dailyBreakEvenCents).toBe(mes.dailyBreakEvenCents);
  });
});

describe("fijos escasos frente al mes anterior", () => {
  it("umbral: por debajo de la mitad avisa; en la mitad o más, no; sin base, no", () => {
    expect(SPARSE_FIXED_RATIO).toBe(0.5);
    expect(isSparseFixed(10_000, 100_000)).toBe(true);
    expect(isSparseFixed(50_000, 100_000)).toBe(false);
    expect(isSparseFixed(0, 100_000)).toBe(false);
    expect(isSparseFixed(10_000, 0)).toBe(false);
  });

  it("aviso solo en el mes en curso con fijos propios; la base NO cambia", () => {
    const sparse = computeBreakEven({ ...base, fixedExpensesMonthCents: 20_000, previousManualFixed: { cents: 300_000, count: 3 } });
    expect(sparse.sparseFixedHint).toEqual({ month: "2026-11", previousCents: 300_000, previousCount: 3 });
    expect(sparse.fixedExpensesMonthCents).toBe(20_000);
    expect(sparse.monthlyBreakEvenCents).toBe(20_000);
    expect(computeBreakEven({ ...base, previousManualFixed: { cents: 300_000, count: 3 } }).sparseFixedHint).toBeNull();
    // Mes pasado o con referencia: no aplica.
    const past = computeBreakEven({ ...base, from: "2026-11-01", to: "2026-11-30", fixedExpensesMonthCents: 20_000, previousManualFixed: { cents: 300_000, count: 3 } });
    expect(past.sparseFixedHint).toBeNull();
    const ref = computeBreakEven({ ...base, usingPreviousMonthFixedExpenses: true, previousManualFixed: { cents: 900_000, count: 3 } });
    expect(ref.sparseFixedHint).toBeNull();
  });
});

describe("presentación del Punto de equilibrio", () => {
  it("rango que cruza de mes: aviso claro con el mes de la fecha final", () => {
    const d = computeBreakEven({ ...base, from: "2026-11-28", to: "2026-12-03" });
    const out = html(d, { from: "2026-11-28", to: "2026-12-03" });
    expect(out).toContain('data-testid="break-even-cross-month"');
    expect(out).toContain("el mes de la fecha final");
    expect(html(computeBreakEven(base))).not.toContain("break-even-cross-month");
  });

  it("referencia del mes anterior: se etiqueta, dice «este mes» solo si es el en curso y enlaza a copiar fijos", () => {
    const fixedExpenseLines = { lines: [{ id: "e1", name: "Alquiler", amountCents: 310_000, date: "2026-11-05" }], count: 1 };
    const cur = html(computeBreakEven({ ...base, usingPreviousMonthFixedExpenses: true, fixedExpenseLines }));
    expect(cur).toContain('data-testid="break-even-reference-note"');
    expect(cur).toContain("Aún no hay gastos fijos este mes");
    expect(cur).toContain(`href="${COPY_FIXED_HREF}"`);
    expect(cur).toContain("Referencia: fijos de Noviembre 2026");
    const pastData = computeBreakEven({ ...base, from: "2026-10-01", to: "2026-10-31", usingPreviousMonthFixedExpenses: true, fixedExpenseLines });
    const past = html(pastData, { from: "2026-10-01", to: "2026-10-31" });
    expect(past).toContain("No hay gastos fijos en Octubre 2026");
    expect(past).not.toContain("este mes");
    expect(past).not.toContain("break-even-copy-link");
  });

  it("fijos escasos: aviso con enlace, sin cambiar el número grande", () => {
    const d = computeBreakEven({
      ...base,
      fixedExpensesMonthCents: 20_000,
      previousManualFixed: { cents: 300_000, count: 3 },
      fixedExpenseLines: { lines: [{ id: "e1", name: "Internet", amountCents: 20_000, date: "2026-12-02" }], count: 1 },
    });
    const out = html(d);
    expect(out).toContain('data-testid="break-even-sparse-note"');
    expect(out).toContain(COPY_FIXED_HREF);
    expect(out).toContain("S/ 200.00");
  });

  it("sin fijos en el mes en curso ofrece copiar los del mes anterior", () => {
    const out = html(computeBreakEven({ ...base, fixedExpensesMonthCents: 0 }));
    expect(out).toContain(COPY_FIXED_HREF);
  });

  it("referencia con variables: línea visible junto a la meta, detalle en el bloque, y la meta intacta", () => {
    const operatingExpenses = { month: expensesSplit(310_000, 31_000, 2), range: expensesSplit(310_000, 31_000, 2) };
    const d = computeBreakEven({ ...base, operatingExpenses });
    expect(d.operatingExpenses.withVariablesMonthlyCents).toBe(341_000);
    expect(d.monthlyBreakEvenCents).toBe(310_000);
    const out = html(d);
    expect(out).toContain('data-testid="break-even-with-variables"');
    expect(out).toContain("S/ 3,410.00");
    expect(out).toContain("la meta no cambia");
    expect(out).toContain("Referencia con 2 gastos variables");
  });

  it("tramo: nota corta con la meta del tramo y sin párrafos largos", () => {
    const d = computeBreakEven({ ...base, from: "2026-12-01", to: "2026-12-07" });
    const out = html(d, { from: "2026-12-01", to: "2026-12-07" });
    expect(out).toContain("meta del tramo");
    expect(out).toContain("Mes completo");
    expect(out).not.toContain("el avance se mide contra");
  });
});
