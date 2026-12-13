import { bookableSlots, offerCandidates, openIntervals, type AgendaSnapshot } from "@/server/agenda/availability";
import type { CalendarSettings } from "@/server/agenda/settings";

/**
 * Los huecos que el motor ofrecería SIN base de datos: las mismas dos piezas puras que usa `computeAvailability`
 * (ofrecer encadenado y filtrar), con lo ocupado que se le pase. La duración es `slotMinutes`, como en una cita
 * sin servicio. No aplica el respiro al filtrar (eso lo hace el cargador).
 */
export function huecosLibres(
  settings: CalendarSettings,
  fromISO: string,
  toISO: string,
  now: Date,
  ocupado: Partial<AgendaSnapshot> = {}
) {
  const snapshot: AgendaSnapshot = { members: [], sessions: [], blocks: [], providers: null, ...ocupado };
  const durationMinutes = settings.slotMinutes;
  return bookableSlots({
    candidates: offerCandidates({ settings, fromISO, toISO, snapshot, durationMinutes, target: {} }),
    open: openIntervals(settings, fromISO, toISO),
    snapshot,
    durationMinutes,
    target: {},
    now,
    minNoticeHours: settings.minNoticeHours,
    timezone: settings.timezone,
  }).map(({ startUtc, endUtc, label }) => ({ startUtc, endUtc, label }));
}
