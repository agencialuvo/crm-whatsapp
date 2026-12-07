import type { DashboardComparisonDto } from "@/lib/salon/types";

/**
 * Panel — cómo se nombra con qué se compara el periodo, para que un tramo parcial («Este mes» hasta hoy) nunca
 * parezca comparado contra un mes entero. Pura: solo fechas de calendario AAAA-MM-DD.
 *
 *  - `previous`: «vs. periodo anterior» (tramo de igual duración justo antes).
 *  - `month` y el tramo comparado es el mes anterior ENTERO: «vs. mes anterior».
 *  - `month` y es solo un tramo (del 1 al N): «vs. 1–N del mes anterior».
 */
export function comparisonVersus(c: Pick<DashboardComparisonDto, "kind" | "from" | "to">): string {
  if (c.kind !== "month") return "vs. periodo anterior";
  const lastDay = new Date(Date.UTC(Number(c.from.slice(0, 4)), Number(c.from.slice(5, 7)), 0)).getUTCDate();
  const toDay = Number(c.to.slice(8, 10));
  if (c.from.endsWith("-01") && toDay >= lastDay) return "vs. mes anterior";
  return `vs. 1–${toDay} del mes anterior`;
}

/** ¿El rango empieza el día 1 y termina antes del último día de ese mes? (un mes en curso, parcial). */
export function isPartialMonthRange(range: { from: string; to: string }): boolean {
  if (!range.from.endsWith("-01") || range.from.slice(0, 7) !== range.to.slice(0, 7)) return false;
  const lastDay = new Date(Date.UTC(Number(range.to.slice(0, 4)), Number(range.to.slice(5, 7)), 0)).getUTCDate();
  return Number(range.to.slice(8, 10)) < lastDay;
}
