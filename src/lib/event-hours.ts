import { isValidInterval, WEEKDAYS, type Interval, type WeekdayKey } from "@/lib/time/slots";

/**
 * Paso C — Días y franjas PROPIOS de un evento. Reglas PURAS (sin base ni reloj).
 *
 * `null` = el evento usa el horario del negocio tal cual (el valor de todos los eventos ya creados). Con horario
 * propio, el motor trabaja con la INTERSECCIÓN: el evento solo puede abrir dentro de lo que el negocio ya abre;
 * nunca amplía el horario general, los turnos del equipo, los bloqueos ni nada de lo demás.
 */

export type EventHours = Partial<Record<WeekdayKey, Interval[]>>;

export const EVENT_HOURS_LIMITS = { intervalsPerDay: 4 } as const;

export const WEEKDAY_LABEL: Record<WeekdayKey, string> = {
  mon: "Lunes",
  tue: "Martes",
  wed: "Miércoles",
  thu: "Jueves",
  fri: "Viernes",
  sat: "Sábado",
  sun: "Domingo",
};

const toMin = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const hhmm = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** Une franjas que se tocan o se solapan y las ordena. */
function merge(list: Interval[]): Interval[] {
  const sorted = [...list].sort((a, b) => a.start.localeCompare(b.start));
  const out: Interval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end) {
      if (iv.end > last.end) last.end = iv.end;
    } else out.push({ start: iv.start, end: iv.end });
  }
  return out;
}

/**
 * Limpia lo que llega (API o base): descarta franjas inválidas y días vacíos, une solapes y ordena. Un horario sin
 * ningún día abierto es `null` («usar el del negocio»), nunca «cerrado siempre».
 */
export function normalizeEventHours(input: unknown): EventHours | null {
  if (typeof input !== "object" || input === null) return null;
  const src = input as Record<string, unknown>;
  const out: EventHours = {};
  for (const day of WEEKDAYS) {
    const raw = src[day];
    if (!Array.isArray(raw)) continue;
    const valid = merge(raw.filter(isValidInterval).map((iv) => ({ start: iv.start, end: iv.end })));
    if (valid.length > 0) out[day] = valid.slice(0, EVENT_HOURS_LIMITS.intervalsPerDay);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Los problemas de un horario escrito a mano (para un mensaje claro en vez de «limpiarlo» en silencio). */
export function eventHoursIssue(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== "object" || Array.isArray(input)) return "El horario del evento no es válido.";
  const src = input as Record<string, unknown>;
  let open = 0;
  for (const day of Object.keys(src)) {
    if (!(WEEKDAYS as string[]).includes(day)) return "El horario del evento trae un día que no existe.";
    const list = src[day];
    if (!Array.isArray(list)) return "El horario del evento no es válido.";
    if (list.length === 0) continue;
    if (list.length > EVENT_HOURS_LIMITS.intervalsPerDay) {
      return `${WEEKDAY_LABEL[day as WeekdayKey]}: máximo ${EVENT_HOURS_LIMITS.intervalsPerDay} franjas por día.`;
    }
    for (const iv of list) {
      if (!isValidInterval(iv)) return `${WEEKDAY_LABEL[day as WeekdayKey]}: cada franja necesita una hora de inicio anterior a la de fin.`;
    }
    const sorted = [...(list as Interval[])].sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]!.start < sorted[i - 1]!.end) return `${WEEKDAY_LABEL[day as WeekdayKey]}: las franjas no pueden solaparse.`;
    }
    open++;
  }
  return open === 0 ? "Marca al menos un día con horario, o usa el horario del negocio." : null;
}

/** La parte de `a` que cae dentro de `b` (ambas ordenadas y sin solapes). */
function overlap(a: Interval[], b: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const x of a) {
    for (const y of b) {
      const start = x.start > y.start ? x.start : y.start;
      const end = x.end < y.end ? x.end : y.end;
      if (start < end) out.push({ start, end });
    }
  }
  return merge(out);
}

/** El horario con el que el motor calcula un evento: lo del negocio recortado a lo que el evento permite. */
export function intersectHours(business: EventHours, event: EventHours | null | undefined): EventHours {
  if (!event) return business;
  const out: EventHours = {};
  for (const day of WEEKDAYS) {
    const a = business[day] ?? [];
    const b = event[day] ?? [];
    const both = overlap(a, b);
    if (both.length > 0) out[day] = both;
  }
  return out;
}

/** ¿Queda algún día con horario? Si no, el evento no tendrá cupos nunca (el panel avisa). */
export const hasOpenDay = (h: EventHours): boolean => Object.keys(h).length > 0;

/** «Lun a vie · 9:00 a.m.–1:00 p.m.» para el listado y la página pública. */
export function hoursSummary(hours: EventHours | null | undefined): string | null {
  if (!hours) return null;
  const fmt = (t: string) => {
    const m = toMin(t);
    const h = Math.floor(m / 60);
    const suffix = h >= 12 ? "p.m." : "a.m.";
    return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, "0")} ${suffix}`;
  };
  const short: Record<WeekdayKey, string> = { mon: "lun", tue: "mar", wed: "mié", thu: "jue", fri: "vie", sat: "sáb", sun: "dom" };
  const parts: string[] = [];
  for (const day of WEEKDAYS) {
    const list = hours[day];
    if (list?.length) parts.push(`${short[day]} ${list.map((iv) => `${fmt(iv.start)}–${fmt(iv.end)}`).join(", ")}`);
  }
  return parts.length ? parts.join(" · ") : null;
}

export { hhmm as minutesToHHMM, toMin as hhmmToMinutes };
