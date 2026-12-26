"use client";

import { useState } from "react";
import { Copy, Plus, X } from "lucide-react";
import { TimeInput } from "@/components/ui/time-input";
import { cn } from "@/lib/utils";

export type HoursInterval = { start: string; end: string };
export type HoursDayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type WeeklyHoursValue = Partial<Record<HoursDayKey, HoursInterval[]>>;

const DAYS: { key: HoursDayKey; label: string; initial: string }[] = [
  { key: "mon", label: "Lunes", initial: "L" },
  { key: "tue", label: "Martes", initial: "M" },
  { key: "wed", label: "Miércoles", initial: "M" },
  { key: "thu", label: "Jueves", initial: "J" },
  { key: "fri", label: "Viernes", initial: "V" },
  { key: "sat", label: "Sábado", initial: "S" },
  { key: "sun", label: "Domingo", initial: "D" },
];

const DEFAULT_INTERVAL: HoursInterval = { start: "09:00", end: "18:00" };
const MAX_INTERVALS = 6;

const toMin = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const toHHmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** La franja siguiente arranca donde terminó la anterior y dura una hora (sin pasar de las 23:59). */
function nextInterval(list: HoursInterval[]): HoursInterval | null {
  const last = list[list.length - 1];
  if (!last) return { ...DEFAULT_INTERVAL };
  const start = toMin(last.end);
  if (start >= 23 * 60) return null;
  return { start: last.end, end: toHHmm(Math.min(start + 60, 23 * 60 + 59)) };
}

const roundBtn =
  "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40";

/**
 * Horario semanal: una fila por día con la inicial en un círculo oscuro. Sin franjas = «No disponible» (con «+» para
 * abrirlo); con franjas, desde-hasta en 12 h, quitar, agregar otra franja y copiar a otros días.
 */
export function WeeklyHoursEditor({ value, onChange }: { value: WeeklyHoursValue; onChange: (next: WeeklyHoursValue) => void }) {
  const [copyFrom, setCopyFrom] = useState<HoursDayKey | null>(null);
  const [targets, setTargets] = useState<Set<HoursDayKey>>(new Set());

  const setDay = (day: HoursDayKey, list: HoursInterval[]) => {
    const next = { ...value };
    if (list.length === 0) delete next[day];
    else next[day] = list;
    onChange(next);
  };

  function applyCopy() {
    if (!copyFrom) return;
    const source = value[copyFrom] ?? [];
    const next = { ...value };
    for (const d of targets) next[d] = source.map((iv) => ({ ...iv }));
    onChange(next);
    setCopyFrom(null);
    setTargets(new Set());
  }

  return (
    <ul className="space-y-1">
      {DAYS.map((day) => {
        const list = value[day.key] ?? [];
        const open = list.length > 0;
        const more = nextInterval(list);
        return (
          <li key={day.key} className="py-2">
            <div className="flex items-start gap-3">
              <span
                title={day.label}
                aria-label={day.label}
                className={cn(
                  "mt-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                  open ? "bg-foreground text-background" : "bg-muted text-text-3"
                )}
              >
                {day.initial}
              </span>

              {!open ? (
                <div className="flex min-h-11 items-center gap-2">
                  <span className="text-text-3">No disponible</span>
                  <button type="button" onClick={() => setDay(day.key, [{ ...DEFAULT_INTERVAL }])} aria-label={`Abrir ${day.label}`} title="Agregar horario" className={roundBtn}>
                    <Plus className="h-5 w-5" aria-hidden />
                  </button>
                </div>
              ) : (
                <div className="min-w-0 flex-1 space-y-2">
                  {list.map((iv, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <TimeInput
                        aria-label={`${day.label}: desde`}
                        value={iv.start}
                        onChange={(v) => setDay(day.key, list.map((x, j) => (j === i ? { ...x, start: v } : x)))}
                        className="w-32"
                      />
                      <span className="text-text-3">–</span>
                      <TimeInput
                        aria-label={`${day.label}: hasta`}
                        value={iv.end}
                        onChange={(v) => setDay(day.key, list.map((x, j) => (j === i ? { ...x, end: v } : x)))}
                        className="w-32"
                      />
                      <button type="button" onClick={() => setDay(day.key, list.filter((_, j) => j !== i))} aria-label={`Quitar franja de ${day.label}`} title="Quitar" className={roundBtn}>
                        <X className="h-5 w-5" aria-hidden />
                      </button>
                      {i === 0 && (
                        <>
                          <button
                            type="button"
                            disabled={!more || list.length >= MAX_INTERVALS}
                            onClick={() => more && setDay(day.key, [...list, more])}
                            aria-label={`Agregar otra franja el ${day.label}`}
                            title="Agregar otra franja"
                            className={roundBtn}
                          >
                            <Plus className="h-5 w-5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCopyFrom((c) => (c === day.key ? null : day.key));
                              setTargets(new Set());
                            }}
                            aria-expanded={copyFrom === day.key}
                            aria-label={`Copiar el horario del ${day.label} a otros días`}
                            title="Copiar a otros días"
                            className={cn(roundBtn, copyFrom === day.key && "bg-accent")}
                          >
                            <Copy className="h-5 w-5" aria-hidden />
                          </button>
                        </>
                      )}
                    </div>
                  ))}

                  {copyFrom === day.key && (
                    <div className="rounded-lg border bg-card p-3 shadow-sm" role="group" aria-label={`Copiar el horario del ${day.label} a`}>
                      <p className="text-xs font-bold uppercase tracking-wide text-text-3">Copiar horario a</p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {DAYS.filter((d) => d.key !== day.key).map((d) => {
                          const on = targets.has(d.key);
                          return (
                            <button
                              key={d.key}
                              type="button"
                              aria-pressed={on}
                              onClick={() =>
                                setTargets((prev) => {
                                  const n = new Set(prev);
                                  if (n.has(d.key)) n.delete(d.key);
                                  else n.add(d.key);
                                  return n;
                                })
                              }
                              className={cn(
                                "rounded-full border px-3 py-1 text-sm font-medium transition-colors",
                                on ? "border-foreground bg-foreground text-background" : "hover:bg-accent"
                              )}
                            >
                              {d.label}
                            </button>
                          );
                        })}
                      </div>
                      <div className="mt-3 flex gap-2">
                        <button type="button" disabled={targets.size === 0} onClick={applyCopy} className="h-9 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground hover:opacity-90 disabled:opacity-40">
                          Copiar
                        </button>
                        <button type="button" onClick={() => setCopyFrom(null)} className="h-9 rounded-lg px-3 text-sm text-text-2 hover:bg-accent">
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
