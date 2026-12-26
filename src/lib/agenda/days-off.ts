import { z } from "zod";
import { addDaysISO, eachDateInRange } from "@/lib/time/slots";

/**
 * Días libres y feriados: cierres de DÍA COMPLETO del negocio o de un profesional. No hay tabla propia: cada día es un
 * bloqueo (`booking.kind = 'block'`), el mismo mecanismo que ya respeta la disponibilidad (un bloqueo con `staff_id`
 * solo le quita los cupos a esa persona). Aquí viven las reglas puras: validar un rango y juntar días seguidos.
 */

/** Cuántos días caben en un solo alta (un cierre largo, unas vacaciones). */
export const DAYS_OFF_MAX_RANGE = 60;
export const DAYS_OFF_NOTE_MAX = 120;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Elige un día válido");

export const daysOffPostSchema = z
  .object({
    from: isoDate,
    /** Último día (incluido). Sin él, solo `from`. */
    to: isoDate.optional(),
    /** Un profesional concreto; ausente o `null` = todo el negocio. */
    staffId: z.string().min(1).nullish(),
    notes: z.string().trim().max(DAYS_OFF_NOTE_MAX).nullish(),
  })
  .strict();

export const daysOffDeleteSchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(DAYS_OFF_MAX_RANGE) }).strict();

/** `2026-02-31` no existe aunque «parezca» una fecha: se comprueba que dé el mismo día al volver. */
const realDay = (iso: string): boolean => {
  const t = Date.parse(`${iso}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === iso;
};

/** Los días del rango o el motivo por el que no vale. */
export function daysInRange(from: string, to: string | undefined): { ok: true; days: string[] } | { ok: false; message: string } {
  const end = to ?? from;
  if (!realDay(from) || !realDay(end)) {
    return { ok: false, message: "Ese día no existe." };
  }
  if (end < from) return { ok: false, message: "El último día no puede ser anterior al primero." };
  const days = eachDateInRange(from, end);
  if (days.length > DAYS_OFF_MAX_RANGE) {
    return { ok: false, message: `Como máximo ${DAYS_OFF_MAX_RANGE} días seguidos por vez.` };
  }
  return { ok: true, days };
}

export type DayOffRow = { id: string; day: string; staffId: string | null; notes: string | null };
export type DayOffRange = {
  from: string;
  to: string;
  staffId: string | null;
  notes: string | null;
  ids: string[];
};

/** Junta los días SEGUIDOS con el mismo alcance (negocio o la misma persona) y el mismo motivo en un solo rango. */
export function groupDaysOff(rows: readonly DayOffRow[]): DayOffRange[] {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day) || (a.staffId ?? "").localeCompare(b.staffId ?? ""));
  const open = new Map<string, DayOffRange>();
  const out: DayOffRange[] = [];
  for (const r of sorted) {
    const key = `${r.staffId ?? ""}|${r.notes ?? ""}`;
    const cur = open.get(key);
    if (cur && addDaysISO(cur.to, 1) === r.day) {
      cur.to = r.day;
      cur.ids.push(r.id);
      continue;
    }
    const next: DayOffRange = { from: r.day, to: r.day, staffId: r.staffId, notes: r.notes, ids: [r.id] };
    open.set(key, next);
    out.push(next);
  }
  return out.sort((a, b) => a.from.localeCompare(b.from) || (a.staffId ?? "").localeCompare(b.staffId ?? ""));
}
