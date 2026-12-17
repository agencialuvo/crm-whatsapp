"use client";

import { useEffect, useState } from "react";
import { blockStartUtc } from "@/lib/time/calendar";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DialogCloseButton } from "@/components/ui/dialog-close";
import { SearchSelect } from "@/components/ui/search-select";
import { Switch } from "@/components/ui/switch";

/**
 * 215 — Bloquear un horario: para compromisos que viven fuera del CRM. Ese
 * tiempo deja de ofrecerse. Se abre desde la barra o tocando un hueco vacío de
 * la rejilla, ya con ese día y esa hora.
 */

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240, 300, 360, 480, 600];

function durationLabel(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function BlockDialog({
  initialDay,
  initialTime,
  timezone,
  onCancel,
  onCreated,
}: {
  initialDay: string;
  initialTime: string;
  timezone: string;
  onCancel: () => void;
  onCreated: (day: string) => void;
}) {
  const [day, setDay] = useState(initialDay);
  const [time, setTime] = useState(initialTime);
  const [minutes, setMinutes] = useState(60);
  const [notes, setNotes] = useState("");
  // Día completo (feriados, cierres): sin hora ni duración, el motor no ofrece nada ese día.
  const [allDay, setAllDay] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Tras bloquear un día que ya tenía citas, se avisa antes de cerrar: siguen agendadas.
  const [warning, setWarning] = useState<{ day: string; count: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // El día y la hora son del NEGOCIO, no del navegador (antes, `new Date()`
    // sobre un datetime-local bloqueaba la hora del reloj de quien miraba).
    const startUtc = allDay ? null : blockStartUtc(day, time, timezone);
    if (!allDay && !startUtc) {
      setError("Esa hora no existe en la zona del negocio");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await fetch("/api/bookings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        allDay
          ? { kind: "block", day, notes: notes.trim() || null }
          : { kind: "block", startUtc, durationMinutes: minutes, notes: notes.trim() || null }
      ),
    }).catch(() => null);
    setBusy(false);
    if (res?.status !== 201) {
      const data = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      setError(data?.error?.message ?? (allDay ? "No se pudo bloquear ese día" : "No se pudo bloquear ese horario"));
      return;
    }
    const created = (await res.json().catch(() => null)) as { affectedSessions?: number } | null;
    if (allDay && created?.affectedSessions) {
      setWarning({ day, count: created.affectedSessions });
      return;
    }
    onCreated(day);
  }

  if (warning) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4" role="alertdialog" aria-modal="true">
        <div className="w-full max-w-sm space-y-4 rounded-lg border bg-popover p-5 shadow-pop">
          <h3 className="text-[16px] font-bold">Día bloqueado</h3>
          <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-sm text-warning-text">
            Ese día ya tenía {warning.count} cita{warning.count === 1 ? "" : "s"} agendada
            {warning.count === 1 ? "" : "s"}. Siguen en pie: reprográmalas o cancélalas desde la agenda.
          </p>
          <div className="flex justify-end">
            <Button type="button" onClick={() => onCreated(warning.day)}>
              Entendido
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bloquear-titulo"
      onClick={onCancel}
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-sm space-y-4 rounded-lg border bg-popover p-5 shadow-pop"
      >
        <DialogCloseButton onClick={onCancel} />
        <div className="pr-8">
          <h3 id="bloquear-titulo" className="text-[16px] font-bold">
            Bloquear horario
          </h3>
          <p className="mt-1 text-sm text-text-3">
            Para compromisos que viven fuera del CRM: ese tiempo deja de ofrecerse.
          </p>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-md border bg-subtle px-3 py-2">
          <div className="min-w-0">
            <p className="text-sm font-medium">Todo el día</p>
            <p className="text-xs text-text-3">Feriados o cierres: no se ofrece ni se agenda nada ese día.</p>
          </div>
          <Switch checked={allDay} onCheckedChange={setAllDay} label="Bloquear el día completo" size="sm" />
        </div>

        <div className={allDay ? "space-y-1.5" : "grid grid-cols-2 gap-3"}>
          <div className="space-y-1.5">
            <Label htmlFor="bloqueo-dia" required>Día</Label>
            <DatePicker id="bloqueo-dia" value={day} onChange={setDay} />
          </div>
          {!allDay && (
            <div className="space-y-1.5">
              <Label htmlFor="bloqueo-hora" required>Hora</Label>
              <Input
                id="bloqueo-hora"
                type="time"
                required
                step={300}
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </div>
          )}
        </div>

        {!allDay && (
          <div className="space-y-1.5">
            <Label htmlFor="bloqueo-duracion" required>Duración</Label>
            <SearchSelect
              id="bloqueo-duracion"
              value={String(minutes)}
              onChange={(v) => setMinutes(Number(v))}
              options={DURATIONS.map((d) => ({ value: String(d), label: durationLabel(d) }))}
              searchPlaceholder="Buscar duración…"
            />
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="bloqueo-nota">Motivo (opcional)</Label>
          <Input
            id="bloqueo-nota"
            value={notes}
            maxLength={120}
            placeholder={allDay ? "Navidad" : "Comida con proveedor"}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>

        <p className="text-xs text-text-3">Hora de la zona del negocio ({timezone}).</p>

        {error && (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || !day || (!allDay && !time)}>
            {busy ? "Bloqueando…" : allDay ? "Bloquear el día" : "Bloquear"}
          </Button>
        </div>
      </form>
    </div>
  );
}
