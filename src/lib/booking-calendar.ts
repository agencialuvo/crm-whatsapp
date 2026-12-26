import { addMonths, longDayLabel, weekdayIndex, weekdayShortNames } from "@/lib/time/calendar";
import { addDaysISO } from "@/lib/time/slots";

/**
 * Paso B — el calendario mensual de la página pública del evento. Reglas PURAS (sin red ni reloj): qué casillas
 * tiene un mes, cuáles se pueden elegir y a qué meses se puede navegar. Los días son fechas del NEGOCIO
 * (`AAAA-MM-DD`); `today` y `lastDay` vienen del servidor (aviso mínimo, ventana máxima y huecos reales ya cuentan allí).
 */

/** `available` se elige; `none` está dentro de la ventana pero sin horarios; `past` ya pasó; `closed` queda fuera de la ventana. */
export type CellState = "available" | "none" | "past" | "closed";
export type CalendarCell = { date: string; day: number; state: CellState };

/** `AAAA-MM` de una fecha. */
export const monthKeyOf = (date: string): string => date.slice(0, 7);
const firstOf = (key: string): string => `${key}-01`;

/** Mes `n` meses antes o después de `key`. */
export function shiftMonth(key: string, n: number): string {
  return monthKeyOf(addMonths(firstOf(key), n));
}

/** «mayo de 2026», en español y sin correr el mes por la zona del navegador. */
export function monthTitle(key: string): string {
  const label = new Intl.DateTimeFormat("es", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${firstOf(key)}T12:00:00Z`));
  return label;
}

/** Primer y último día de un mes, recortados a la ventana reservable; `null` si no cae nada dentro. */
export function monthRange(key: string, today: string, lastDay: string): { from: string; to: string } | null {
  const first = firstOf(key);
  const last = addDaysISO(addMonths(first, 1), -1);
  const from = first > today ? first : today;
  const to = last < lastDay ? last : lastDay;
  return from > to ? null : { from, to };
}

/** ¿Se puede ir al mes anterior? Solo si ese mes todavía toca la ventana (no se navega al pasado). */
export const canGoPrev = (key: string, today: string): boolean => shiftMonth(key, -1) >= monthKeyOf(today);
/** ¿Se puede ir al mes siguiente? Solo si empieza dentro de la ventana máxima del evento. */
export const canGoNext = (key: string, lastDay: string): boolean => shiftMonth(key, 1) <= monthKeyOf(lastDay);

function stateOf(date: string, today: string, lastDay: string, available: ReadonlySet<string>): CellState {
  if (date < today) return "past";
  if (date > lastDay) return "closed";
  return available.has(date) ? "available" : "none";
}

/**
 * Las semanas del mes, de lunes a domingo. Las casillas de relleno (días de otro mes) son `null`, para que la
 * cuadrícula quede alineada sin mostrar números que no son de este mes.
 */
export function monthGrid(
  key: string,
  today: string,
  lastDay: string,
  available: ReadonlySet<string>
): (CalendarCell | null)[][] {
  const first = firstOf(key);
  const daysInMonth = Number(addDaysISO(addMonths(first, 1), -1).slice(8, 10));
  const cells: (CalendarCell | null)[] = Array.from({ length: weekdayIndex(first) }, () => null);
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${key}-${String(d).padStart(2, "0")}`;
    cells.push({ date, day: d, state: stateOf(date, today, lastDay, available) });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (CalendarCell | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** El primer día con horarios (o `null`): el mes que se abre al entrar si el actual ya no tiene. */
export function firstAvailableDay(dates: Iterable<string>): string | null {
  let best: string | null = null;
  for (const d of dates) if (best === null || d < best) best = d;
  return best;
}

/** «miércoles, 14 de mayo» de un día del negocio. */
export const dayTitle = longDayLabel;
export const weekdayInitials = (): readonly string[] => weekdayShortNames();

/**
 * Una portada solo se pinta si es una URL segura: relativa a este sitio (`/api/medios/…`) o `http(s)`.
 * Cualquier otra cosa (`javascript:`, `data:`, vacío) se ignora y la página queda sin foto, sin huecos rotos.
 */
export function safeCoverUrl(url: string | null | undefined): string | null {
  const raw = (url ?? "").trim();
  if (!raw) return null;
  if (raw.startsWith("/") && !raw.startsWith("//")) return raw;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}
