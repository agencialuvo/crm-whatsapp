"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchSelect } from "@/components/ui/search-select";
import { DAYS_OFF_MAX_RANGE, DAYS_OFF_NOTE_MAX, type DayOffRange } from "@/lib/agenda/days-off";
import { longDayLabel } from "@/lib/time/calendar";

/**
 * Ajustes → Agenda → Días libres y feriados. Cierra días COMPLETOS: de todo el negocio o de un profesional. Es el mismo
 * bloqueo que ya respeta la disponibilidad, así que al guardar, «Próximos huecos» (y todo enlace de reserva) lo refleja.
 * Cada alta y cada baja se guardan solas, sin pasar por el botón «Guardar» de la pantalla.
 */

type View = {
  timezone: string;
  ranges: (DayOffRange & { staffName: string | null })[];
  staff: { id: string; name: string }[];
};

const ALL = "__negocio__";

function rangeLabel(r: { from: string; to: string }): string {
  return r.from === r.to ? longDayLabel(r.from) : `${longDayLabel(r.from)} → ${longDayLabel(r.to)}`;
}

export function DaysOffCard({ onChanged }: { /** Tras cerrar o reabrir días: para recalcular «Próximos huecos». */ onChanged?: () => void }) {
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [scope, setScope] = useState(ALL);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/calendar/days-off").catch(() => null);
    if (!res?.ok) return setFailed(true);
    setView((await res.json()) as View);
    setFailed(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function add() {
    setBusy(true);
    setError(null);
    setInfo(null);
    const res = await fetch("/api/calendar/days-off", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        from,
        ...(to && to !== from ? { to } : {}),
        staffId: scope === ALL ? null : scope,
        notes: notes.trim() || null,
      }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      setError(data?.error?.message ?? "No se pudo cerrar ese día");
      return;
    }
    const data = (await res.json()) as { created: number; alreadyBlocked: number; affectedSessions: number };
    const parts = [data.created === 1 ? "1 día cerrado" : `${data.created} días cerrados`];
    if (data.alreadyBlocked) parts.push(`${data.alreadyBlocked} ya estaban cerrados`);
    if (data.affectedSessions) {
      parts.push(
        `${data.affectedSessions} ${data.affectedSessions === 1 ? "cita ya agendada sigue" : "citas ya agendadas siguen"} en pie: revísalas en Citas`
      );
    }
    setInfo(parts.join(" · "));
    setFrom("");
    setTo("");
    setNotes("");
    await load();
    onChanged?.();
  }

  async function reopen(range: DayOffRange) {
    setBusy(true);
    setError(null);
    setInfo(null);
    const res = await fetch("/api/calendar/days-off", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: range.ids }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError("No se pudo reabrir ese día");
      return;
    }
    await load();
    onChanged?.();
  }

  const hasStaff = (view?.staff.length ?? 0) > 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Días libres y feriados</CardTitle>
        <CardDescription>
          Días en que no se atiende: no se ofrece ni se agenda nada. Puedes cerrar todo el negocio o solo a una persona
          del equipo. Se guardan al instante.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="dayoff-from" required>Desde</Label>
            <DatePicker
              id="dayoff-from"
              value={from}
              onChange={(v) => {
                setFrom(v);
                if (to && v && to < v) setTo(v);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dayoff-to">Hasta (opcional)</Label>
            <DatePicker id="dayoff-to" value={to} min={from || undefined} onChange={setTo} />
          </div>
        </div>

        {hasStaff && (
          <div className="space-y-1.5">
            <Label htmlFor="dayoff-scope">Aplica a</Label>
            <SearchSelect
              id="dayoff-scope"
              value={scope}
              onChange={setScope}
              options={[
                { value: ALL, label: "Todo el negocio" },
                ...(view?.staff ?? []).map((s) => ({ value: s.id, label: s.name })),
              ]}
              searchPlaceholder="Buscar persona…"
              className="max-w-xs"
              triggerClassName="bg-card px-2"
            />
            <p className="text-xs text-text-3">
              Si eliges a una persona, solo ella deja de recibir citas esos días; el resto del equipo sigue atendiendo.
            </p>
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="dayoff-notes">Motivo (opcional)</Label>
          <Input
            id="dayoff-notes"
            maxLength={DAYS_OFF_NOTE_MAX}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Navidad, vacaciones, feriado nacional…"
          />
          <p className="text-xs text-text-3">Hasta {DAYS_OFF_MAX_RANGE} días seguidos por vez. Hora de {view?.timezone ?? "tu zona"}.</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={busy || !from} onClick={() => void add()}>
            {busy ? "Guardando…" : "Cerrar días"}
          </Button>
          {info && <span className="text-sm text-brand-text">{info}</span>}
          {error && (
            <span role="alert" className="text-sm text-destructive">
              {error}
            </span>
          )}
        </div>

        <div className="space-y-2 border-t border-border pt-4">
          <p className="text-sm font-medium">Próximos cierres</p>
          {failed && <p className="text-sm text-text-3">No se pudieron cargar los cierres.</p>}
          {!failed && view === null && <p className="text-sm text-text-3">Cargando…</p>}
          {view && view.ranges.length === 0 && <p className="text-sm text-text-3">No hay días cerrados por venir.</p>}
          {view && view.ranges.length > 0 && (
            <ul className="space-y-1.5">
              {view.ranges.map((r) => (
                <li
                  key={r.ids.join(",")}
                  className="flex items-center justify-between gap-3 rounded-sm border border-border px-3 py-2 text-sm"
                >
                  <span className="min-w-0">
                    <span className="block font-medium">{rangeLabel(r)}</span>
                    <span className="block text-xs text-text-3">
                      {r.staffId ? `Solo ${r.staffName ?? "un profesional"}` : "Todo el negocio"}
                      {r.notes ? ` · ${r.notes}` : ""}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void reopen(r)}
                    className="shrink-0 text-xs text-text-3 hover:text-foreground disabled:opacity-50"
                  >
                    Reabrir
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
