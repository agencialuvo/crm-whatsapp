import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FunnelCards } from "@/components/negocio/dashboard-funnel";
import type { FunnelTotalsDto } from "@/lib/salon/funnel";

/** Paso 2 del Panel: el interruptor «Comparar» solo oculta las comparativas; los valores y el contexto quedan. */

const now: FunnelTotalsDto = { count: 3, revenueCents: 10_000, commissionsCents: 4_000, afterCommissionsCents: 6_000, expensesCents: 20_000, netCents: -14_000 };
const before: FunnelTotalsDto = { count: 5, revenueCents: 20_000, commissionsCents: 8_000, afterCommissionsCents: 12_000, expensesCents: 5_000, netCents: -30_000 };

const html = (compare: boolean) =>
  renderToStaticMarkup(
    createElement(FunnelCards, { funnel: now, previous: before, versus: "vs. 1–7 nov", currency: "PEN", loading: false, compare })
  );

describe("Panel: interruptor Comparar", () => {
  it("encendido (por defecto) muestra «vs.» y «sin base»", () => {
    const on = renderToStaticMarkup(
      createElement(FunnelCards, { funnel: now, previous: before, versus: "vs. 1–7 nov", currency: "PEN", loading: false })
    );
    expect(on).toContain("vs. 1–7 nov");
    expect(on).toContain("sin base");
  });

  it("apagado oculta vs., %, sin base y diferencia, pero conserva valores y contexto", () => {
    const off = html(false);
    expect(off).not.toContain("vs. 1–7 nov");
    expect(off).not.toContain("sin base");
    expect(off).not.toContain("dif.");
    expect(off).not.toMatch(/\d%</);
    expect(off).toContain("Ingresos totales");
    expect(off).toContain("Ganancia neta");
    expect(off).toContain("Gastos"); // línea de contexto de la pérdida
  });
});
