import { describe, expect, it } from "vitest";
import {
  FIXED_EXPENSE_LINES_LIMIT,
  computeBreakEven,
  fixedExpensesHref,
  type FixedExpenseLine,
} from "@/lib/salon/break-even";
import { COPY_FIXED_MAX_ITEMS, carryOverDate, copyFixedInputSchema, expenseNameKey } from "@/lib/salon/expenses";

/**
 * Punto de equilibrio: de dónde salen los gastos fijos (desglose, mes de referencia y enlace a Gastos) y las
 * reglas puras de «Copiar fijos del mes anterior». Lo que toca Postgres está en `gastos-fijos-live`.
 */

const base = {
  from: "2026-11-01",
  to: "2026-11-30",
  today: "2026-11-15",
  weekdays: [0, 1, 2, 3, 4, 5],
  weekdaysSource: "schedule" as const,
  fixedExpensesMonthCents: 300_000,
  usingPreviousMonthFixedExpenses: false,
  commissionRate: 0.4,
  commissionRateSource: "period" as const,
  avgTicketCents: 5_000,
  revenueCents: 0,
};

const line = (n: number, amountCents = 1000): FixedExpenseLine => ({
  id: `exi_${n}`,
  name: `Gasto ${n}`,
  amountCents,
  date: "2026-11-05",
});

describe("origen de los gastos fijos en el punto de equilibrio", () => {
  it("con fijos del mes en curso: ese mes, sin marca de referencia, y el desglose que llega", () => {
    const d = computeBreakEven({ ...base, fixedExpenseLines: { lines: [line(1), line(2)], count: 2 } });
    expect(d.fixedExpenses).toMatchObject({
      month: "2026-11",
      reference: false,
      from: "2026-11-01",
      to: "2026-11-30",
      count: 2,
      truncated: false,
    });
    expect(d.fixedExpenses.lines.map((l) => l.id)).toEqual(["exi_1", "exi_2"]);
    expect(d.usingPreviousMonthFixedExpenses).toBe(false);
  });

  it("sin fijos este mes se usa el anterior como referencia, y el enlace apunta a ESE mes", () => {
    const d = computeBreakEven({
      ...base,
      usingPreviousMonthFixedExpenses: true,
      fixedExpenseLines: { lines: [line(1)], count: 1 },
    });
    expect(d.fixedExpenses).toMatchObject({ month: "2026-10", reference: true, from: "2026-10-01", to: "2026-10-31" });
    expect(fixedExpensesHref(d.fixedExpenses)).toBe("/gastos?from=2026-10-01&to=2026-10-31&kind=fixed");
  });

  it("el mes anterior de enero es diciembre del año anterior", () => {
    const d = computeBreakEven({
      ...base,
      from: "2027-01-01",
      to: "2027-01-31",
      today: "2027-01-10",
      usingPreviousMonthFixedExpenses: true,
    });
    expect(d.fixedExpenses).toMatchObject({ month: "2026-12", from: "2026-12-01", to: "2026-12-31" });
  });

  it("el enlace del mes en curso abre el mes entero con solo los fijos", () => {
    const d = computeBreakEven({ ...base });
    expect(fixedExpensesHref(d.fixedExpenses)).toBe("/gastos?from=2026-11-01&to=2026-11-30&kind=fixed");
  });

  it("con un rango parcial, el mes de la cuenta sigue siendo el del último día (mes completo)", () => {
    const d = computeBreakEven({ ...base, from: "2026-11-10", to: "2026-11-20" });
    expect(d.fixedExpenses).toMatchObject({ month: "2026-11", from: "2026-11-01", to: "2026-11-30" });
  });

  it("se listan hasta el tope y se dice que hay más; el conteo es el real", () => {
    const many = Array.from({ length: FIXED_EXPENSE_LINES_LIMIT + 10 }, (_, i) => line(i));
    const d = computeBreakEven({ ...base, fixedExpenseLines: { lines: many, count: many.length + 5 } });
    expect(d.fixedExpenses.lines).toHaveLength(FIXED_EXPENSE_LINES_LIMIT);
    expect(d.fixedExpenses.count).toBe(many.length + 5);
    expect(d.fixedExpenses.truncated).toBe(true);
  });

  it("no cambia la cuenta: el equilibrio sale solo del total de gastos fijos", () => {
    const a = computeBreakEven({ ...base });
    const b = computeBreakEven({ ...base, fixedExpenseLines: { lines: [line(1)], count: 1 } });
    expect(b.monthlyBreakEvenCents).toBe(a.monthlyBreakEvenCents);
    expect(b.dailyBreakEvenCents).toBe(a.dailyBreakEvenCents);
  });
});

describe("copiar fijos: fecha de la copia", () => {
  it("conserva el día del mes dentro del mes destino", () => {
    expect(carryOverDate("2026-10-05", "2026-11-01")).toBe("2026-11-05");
    expect(carryOverDate("2026-10-15", "2026-11-09")).toBe("2026-11-15");
  });

  it("un día que el mes destino no tiene cae en su último día", () => {
    expect(carryOverDate("2026-10-31", "2026-11-01")).toBe("2026-11-30");
    expect(carryOverDate("2026-12-31", "2027-02-01")).toBe("2027-02-28");
    expect(carryOverDate("2027-12-30", "2028-02-01")).toBe("2028-02-29");
  });
});

describe("copiar fijos: contrato de entrada", () => {
  const ok = { items: [{ sourceId: "exi_1", totalPriceCents: 80_000 }] };

  it("acepta un gasto con su monto (también 0) y la confirmación opcional", () => {
    expect(copyFixedInputSchema.safeParse(ok).success).toBe(true);
    expect(copyFixedInputSchema.safeParse({ items: [{ sourceId: "exi_1", totalPriceCents: 0 }], confirmDuplicates: true }).success).toBe(true);
  });

  it("rechaza lista vacía, montos negativos o con decimales y demasiados gastos", () => {
    expect(copyFixedInputSchema.safeParse({ items: [] }).success).toBe(false);
    expect(copyFixedInputSchema.safeParse({ items: [{ sourceId: "exi_1", totalPriceCents: -1 }] }).success).toBe(false);
    expect(copyFixedInputSchema.safeParse({ items: [{ sourceId: "exi_1", totalPriceCents: 10.5 }] }).success).toBe(false);
    expect(copyFixedInputSchema.safeParse({ items: [{ sourceId: "", totalPriceCents: 1 }] }).success).toBe(false);
    const tooMany = Array.from({ length: COPY_FIXED_MAX_ITEMS + 1 }, (_, i) => ({ sourceId: `exi_${i}`, totalPriceCents: 1 }));
    expect(copyFixedInputSchema.safeParse({ items: tooMany }).success).toBe(false);
  });

  it("la llave de nombre ignora mayúsculas y espacios sobrantes", () => {
    expect(expenseNameKey("  Alquiler   del  LOCAL ")).toBe("alquiler del local");
  });
});
