import type { DashboardComparisonDto } from "@/lib/salon/types";

/**
 * Panel — cómo se nombra con qué se compara el periodo, para que un tramo parcial («Este mes» hasta hoy) nunca
 * parezca comparado contra un mes entero. Pura: solo fechas de calendario AAAA-MM-DD.
 *
 *  - `month` y el tramo comparado es el mes anterior ENTERO: «vs. mes anterior».
 *  - `month` y es solo un tramo (del 1 al N): «vs. 1–7 nov» (siempre con el mes: inequívoco).
 *  - `previous`: el tramo de igual duración justo antes, con sus fechas («vs. 24–30 nov»).
 */

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const;

const dayNum = (iso: string) => Number(iso.slice(8, 10));
const monthAbbr = (iso: string) => MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);

/** «7 nov», «1–7 nov» o «28 nov–4 dic» (sin pasar por Date). */
export function shortRangeLabel(from: string, to: string): string {
  if (from === to) return `${dayNum(from)} ${monthAbbr(from)}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return `${dayNum(from)}–${dayNum(to)} ${monthAbbr(to)}`;
  return `${dayNum(from)} ${monthAbbr(from)}–${dayNum(to)} ${monthAbbr(to)}`;
}

export function comparisonVersus(c: Pick<DashboardComparisonDto, "kind" | "from" | "to">): string {
  if (c.kind !== "month") return `vs. ${shortRangeLabel(c.from, c.to)}`;
  const lastDay = new Date(Date.UTC(Number(c.from.slice(0, 4)), Number(c.from.slice(5, 7)), 0)).getUTCDate();
  if (c.from.endsWith("-01") && dayNum(c.to) >= lastDay) return "vs. mes anterior";
  return `vs. ${shortRangeLabel(c.from, c.to)}`;
}

/** ¿El rango empieza el día 1 y termina antes del último día de ese mes? (un mes en curso, parcial). */
export function isPartialMonthRange(range: { from: string; to: string }): boolean {
  if (!range.from.endsWith("-01") || range.from.slice(0, 7) !== range.to.slice(0, 7)) return false;
  const lastDay = new Date(Date.UTC(Number(range.to.slice(0, 4)), Number(range.to.slice(5, 7)), 0)).getUTCDate();
  return dayNum(range.to) < lastDay;
}
