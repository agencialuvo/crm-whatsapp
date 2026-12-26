"use client";

import { TimeInput } from "@/components/ui/time-input";
import { EVENT_HOURS_LIMITS, WEEKDAY_LABEL, type EventHours } from "@/lib/event-hours";
import { WEEKDAYS, type WeekdayKey } from "@/lib/time/slots";
import { cn } from "@/lib/utils";

const DEFAULT_INTERVAL = { start: "09:00", end: "18:00" };

/** Un punto de partida razonable al pasar a «horario propio»: lunes a viernes, 9:00 a.m. a 6:00 p.m. */
export const STARTER_HOURS: EventHours = {
  mon: [{ ...DEFAULT_INTERVAL }],
  tue: [{ ...DEFAULT_INTERVAL }],
  wed: [{ ...DEFAULT_INTERVAL }],
  thu: [{ ...DEFAULT_INTERVAL }],
  fri: [{ ...DEFAULT_INTERVAL }],
};

/**
 * Paso C — los días y franjas de UN evento. Misma forma que Ajustes → Agenda (día cerrado = sin franjas; horas en
 * 12 h con `TimeInput`). Estas franjas se cruzan con el horario del negocio: nunca lo amplían.
 */
export function EventHoursEditor({ value, onChange }: { value: EventHours; onChange: (next: EventHours) => void }) {
  const setDay = (day: WeekdayKey, list: { start: string; end: string }[]) => {
    const next = { ...value };
    if (list.length === 0) delete next[day];
    else next[day] = list;
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {WEEKDAYS.map((day) => {
        const list = value[day] ?? [];
        const open = list.length > 0;
        return (
          <div key={day} className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-3">
            <button
              type="button"
              aria-pressed={open}
              onClick={() => setDay(day, open ? [] : [{ ...DEFAULT_INTERVAL }])}
              className={cn(
                "w-24 shrink-0 rounded-sm px-2 py-1 text-left text-sm font-medium transition-colors sm:mt-1",
                open ? "bg-brand-tint text-brand-text" : "text-text-3 hover:bg-accent"
              )}
            >
              {WEEKDAY_LABEL[day]}
            </button>
            <div className="flex-1 space-y-1.5">
              {!open && <span className="text-sm text-text-3">No se reserva este día</span>}
              {list.map((iv, i) => (
                <div key={i} className="flex items-center gap-2">
                  <TimeInput
                    aria-label={`${WEEKDAY_LABEL[day]}: desde`}
                    value={iv.start}
                    onChange={(v) => setDay(day, list.map((x, j) => (j === i ? { ...x, start: v } : x)))}
                    className="min-w-0 flex-1 sm:w-36 sm:flex-none"
                  />
                  <span className="text-text-3">a</span>
                  <TimeInput
                    aria-label={`${WEEKDAY_LABEL[day]}: hasta`}
                    value={iv.end}
                    onChange={(v) => setDay(day, list.map((x, j) => (j === i ? { ...x, end: v } : x)))}
                    className="min-w-0 flex-1 sm:w-36 sm:flex-none"
                  />
                  <button type="button" onClick={() => setDay(day, list.filter((_, j) => j !== i))} className="text-sm text-text-3 hover:text-foreground" aria-label="Quitar franja">
                    ×
                  </button>
                </div>
              ))}
              {open && list.length < EVENT_HOURS_LIMITS.intervalsPerDay && (
                <button
                  type="button"
                  onClick={() => setDay(day, [...list, { start: list[list.length - 1]?.end ?? DEFAULT_INTERVAL.start, end: "23:00" }])}
                  className="text-xs text-brand-text hover:underline"
                >
                  + otra franja
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
