import { AGENDA_STEP_MS } from "@/lib/time/slots";

/**
 * Módulo SALON — la geometría del tablero por tiempo real. Puro: sin DOM ni reloj.
 *
 * El eje vertical son las FILAS del tablero una detrás de otra (los tramos cerrados entre ellas no ocupan sitio),
 * y dentro de cada fila la posición es proporcional a los minutos.
 */

export const PX_PER_MIN = 1.6;

export type Row = { startMs: number; endMs: number };

/** Un hueco a menos de esto del final de la cita anterior se pega a él al hacer clic. */
const CLICK_MAGNET_MS = 15 * 60_000;
/** Al soltar arrastrando, el imán es más corto: la hora elegida manda. */
const DRAG_MAGNET_MS = 7.5 * 60_000;

const heightOf = (r: Row): number => ((r.endMs - r.startMs) / 60_000) * PX_PER_MIN;

export function axisHeight(rows: readonly Row[]): number {
  return rows.reduce((sum, r) => sum + heightOf(r), 0);
}

/** Instante → píxel. En un tramo sin fila cae en el borde de la siguiente. */
export function yOf(rows: readonly Row[], ms: number): number {
  let top = 0;
  for (const r of rows) {
    if (ms < r.startMs) return top;
    if (ms < r.endMs) return top + ((ms - r.startMs) / 60_000) * PX_PER_MIN;
    top += heightOf(r);
  }
  return top;
}

/** Píxel → instante. Fuera del eje se queda en sus extremos. */
export function msAt(rows: readonly Row[], y: number): number {
  let top = 0;
  for (const r of rows) {
    const h = heightOf(r);
    if (y < top + h) return r.startMs + (Math.max(0, y - top) / PX_PER_MIN) * 60_000;
    top += h;
  }
  return rows[rows.length - 1]?.endMs ?? 0;
}

const ceilStep = (ms: number) => Math.ceil(ms / AGENDA_STEP_MS) * AGENDA_STEP_MS;

/**
 * La hora de inicio que corresponde a un punto de una columna: múltiplo de 5 min y, si queda junto al final de una
 * cita (más el respiro), justo ahí, para no dejar tiempo muerto. `ends` = finales de las citas de esa columna.
 */
export function snapStart(input: { ms: number; ends: readonly number[]; bufferMs: number; mode: "click" | "drag" }): number {
  const { ms, bufferMs, mode } = input;
  const magnet = mode === "click" ? CLICK_MAGNET_MS : DRAG_MAGNET_MS;
  let best: number | null = null;
  for (const end of input.ends) {
    const edge = ceilStep(end + bufferMs);
    // Dentro del respiro también se salta al primer instante válido.
    const near =
      mode === "click" ? ms >= end && ms - edge < magnet : Math.abs(ms - edge) <= magnet;
    if (near && (best === null || Math.abs(ms - edge) < Math.abs(ms - best))) best = edge;
  }
  if (best !== null) return best;
  const round = mode === "click" ? Math.floor : Math.round;
  return round(ms / AGENDA_STEP_MS) * AGENDA_STEP_MS;
}

/**
 * Una hora escrita a mano («1045», «945», «10:45», «2 pm», «3:30 p. m.») → minutos del día posibles, el más
 * probable primero. Sin «a. m./p. m.», de 1 a 6 se entiende antes la tarde. Lista vacía = no es una hora.
 */
export function parseTimeInput(text: string): number[] {
  const clean = text.toLowerCase().replace(/[\s.]/g, "");
  const m = /^(\d{1,2})(?:[:h]?(\d{2}))?(am|pm|a|p)?$/.exec(clean);
  if (!m) return [];
  const hour = Number(m[1]);
  const minute = Number(m[2] ?? "0");
  const suffix = m[3];
  if (hour > 23 || minute > 59) return [];
  const at = (h: number) => h * 60 + minute;
  if (suffix) return hour >= 1 && hour <= 12 ? [at((hour % 12) + (suffix.startsWith("p") ? 12 : 0))] : [];
  if (hour === 0 || hour > 12) return [at(hour)];
  if (hour === 12) return [at(12), at(0)];
  return hour <= 6 ? [at(hour + 12), at(hour)] : [at(hour), at(hour + 12)];
}
