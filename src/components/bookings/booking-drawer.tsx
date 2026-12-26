"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarClock, MessageSquareText, Sparkles, Video, X } from "lucide-react";
import { addDaysISO, timeInTz } from "@/lib/time/slots";
import {
  bookingSegments,
  dayHeading,
  groupSlotsByDay,
  hhmm,
  longDayLabel,
  type DaySlot,
} from "@/lib/time/calendar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseTimeInput } from "@/lib/salon/board-layout";
import { cn } from "@/lib/utils";
import {
  bookingTitle,
  bookingTone,
  calendarSyncLine,
  canRetrySync,
  googleConflictOf,
  isConfirmed,
  statusLabel,
  type Booking,
} from "./booking-look";
import { hhmmTo12h } from "@/lib/time/slots";
import { BookingAnswers } from "@/components/bookings/booking-answers";
import { BookingHistory } from "@/components/bookings/booking-history";
import { BookingPaymentPanel } from "@/components/bookings/booking-payment-panel";

/**
 * 215 — La cita, abierta, sin salir del calendario. Tiene TODO lo que tenía la
 * tarjeta de la lista de antes (acciones, enlace, notas y el reintento del
 * enlace): el calendario cambia cómo se ve la agenda, no lo que se puede hacer
 * con ella.
 */

export type ActResult = { ok: true } | { ok: false; message: string };

export function BookingDrawer({
  booking: b,
  timezone,
  today,
  nowMs,
  onClose,
  onAct,
  onRescheduled,
}: {
  booking: Booking;
  timezone: string;
  today: string;
  nowMs: number;
  onClose: () => void;
  /** PATCH a la cita; devuelve el error del servidor si lo hay. */
  onAct: (body: Record<string, unknown>) => Promise<ActResult>;
  /** La cita se movió: el calendario salta a su día nuevo. */
  onRescheduled: (startUtc: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rescheduling, setRescheduling] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  // Otra cita, otro panel: ni el error ni el selector de horarios se heredan.
  useEffect(() => {
    setError(null);
    setRescheduling(false);
    setConfirmingCancel(false);
  }, [b.id]);

  // Escape cierra: el mismo gesto que el cajón del Pipeline.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function run(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    const result = await onAct(body);
    setBusy(false);
    if (!result.ok) setError(result.message);
    return result.ok;
  }

  const segments = bookingSegments(b.scheduledAtUtc, b.durationMinutes, timezone);
  const first = segments[0];
  const last = segments[segments.length - 1];
  const isSession = b.kind === "session";
  // Paso 4: lo ocupado que viene de Google Calendar se cambia allí; aquí solo se ve.
  const fromGoogle = b.busySource === "google";
  const active = b.status === "agendada" && !fromGoogle;
  const endMs = Date.parse(b.scheduledAtUtc) + b.durationMinutes * 60_000;
  const tone = bookingTone(b);

  return (
    <>
      {/* Velo solo en el celular, donde el panel tapa todo. En escritorio el
          panel es lateral y NO modal, como el detalle de Google: tocar otra
          cita del calendario cambia el panel sin cerrarlo primero. */}
      <button
        aria-label="Cerrar la cita"
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0 z-40 bg-overlay md:hidden"
      />

      <aside
        role="dialog"
        aria-label={`${isSession ? "Cita" : "Bloqueo"}: ${bookingTitle(b)}`}
        className="fixed inset-y-0 right-0 z-50 flex w-[min(400px,94vw)] flex-col border-l bg-popover shadow-pop lg:static lg:z-auto lg:w-[360px] lg:shrink-0 lg:shadow-none"
      >
        <header className="flex items-center justify-between border-b px-4 py-3">
          <h3 className="kicker text-text-2">{isSession ? "Cita" : "Bloqueo de horario"}</h3>
          <button
            autoFocus
            onClick={onClose}
            aria-label="Cerrar el panel de la cita"
            className="rounded p-1 text-text-3 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft"
          >
            <X className="h-4 w-4" strokeWidth={1.7} />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto">
          {/* Qué y cuándo */}
          <section className="space-y-3 border-b p-4">
            <div className="flex items-start gap-3">
              <span aria-hidden className={cn("mt-1.5 h-3 w-3 shrink-0 rounded-full", tone.dot)} />
              <div className="min-w-0">
                <p
                  className={cn(
                    "text-[17px] font-bold leading-snug",
                    b.status === "cancelada" && "text-text-3 line-through"
                  )}
                >
                  {bookingTitle(b)}
                </p>
                {first && last && (
                  <p className="mt-0.5 text-sm text-text-2 first-letter:uppercase">
                    {longDayLabel(first.day)} · {hhmmTo12h(hhmm(first.startMin))} – {hhmmTo12h(hhmm(last.endMin))}
                    {last.day !== first.day && " del día siguiente"}
                  </p>
                )}
                <p className="text-xs text-text-3">
                  {b.durationMinutes} min · {timezone}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <Badge
                variant={
                  b.status === "realizada" || isConfirmed(b)
                    ? "success"
                    : b.status === "no_show"
                      ? "warning"
                      : b.status === "cancelada"
                        ? "secondary"
                        : b.status === "pendiente_pago"
                          ? "warning"
                        : "default"
                }
              >
                {statusLabel(b)}
              </Badge>
              {isSession && (
                <Badge variant="secondary" className="gap-1">
                  {b.source === "ai" && <Sparkles className="h-3 w-3" />}
                  {b.source === "ai" ? "Agendó la IA" : b.source === "booking_link" ? "Enlace de reserva" : "Manual"}
                </Badge>
              )}
              {b.isTest && <Badge variant="secondary">Prueba del Laboratorio</Badge>}
              {canRetrySync(b) && <Badge variant="warning">Sin enlace</Badge>}
            </div>

            {active && endMs < nowMs && isSession && (
              <p className="rounded-sm bg-warning-tint px-3 py-2 text-xs text-warning-text">
                La hora ya pasó: márcala como realizada o como que no asistió.
              </p>
            )}
          </section>

          {/* Paso 4: el cobro de la reserva por enlace (confirmar el pago o liberar el hueco). */}
          {isSession && b.payment && (
            <BookingPaymentPanel
              payment={b.payment}
              timezone={timezone}
              busy={busy}
              onConfirm={(reference) => void run({ action: "confirm_payment", ...(reference ? { reference } : {}) })}
              onFail={() => void run({ action: "fail_payment" })}
            />
          )}

          {/* Con quién y dónde (la nota de un bloqueo ya es su título) */}
          {((b.contact && b.conversationId) || b.meetingLink || (b.notes && isSession) || (b.formAnswers.length > 0 && isSession) || (b.changes.length > 1 && isSession)) && (
            <section className="space-y-2 border-b p-4">
              {b.contact && b.conversationId && (
                <Link
                  href={`/bandeja?contact=${b.contact.id}`}
                  className="flex w-full items-center justify-center gap-2 rounded-md border bg-secondary px-3 py-2 text-sm font-medium hover:bg-accent"
                >
                  <MessageSquareText className="h-4 w-4" /> Abrir conversación
                </Link>
              )}
              {b.meetingLink && (
                <a
                  href={b.meetingLink}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="flex items-center gap-2 break-all text-sm text-brand-text hover:underline"
                >
                  <Video className="h-4 w-4 shrink-0" /> Enlace de la reunión
                </a>
              )}
              {(b.connector === "google" || b.calendarSync) && (
                <p className="text-xs text-text-3">
                  Mueve y cancela desde Vocero: los cambios hechos en Google Calendar no se importan.
                </p>
              )}
              {b.notes && isSession && (
                <div>
                  <p className="kicker mb-1">Notas</p>
                  <p className="whitespace-pre-wrap text-sm text-text-2">{b.notes}</p>
                </div>
              )}
              {isSession && <BookingAnswers answers={b.formAnswers} />}
              {isSession && <BookingHistory changes={b.changes} timezone={timezone} />}
            </section>
          )}

          {/* El proveedor falló al crear la reunión. La cita existe; lo único
              que falta es el enlace, y se reintenta desde aquí — sin esto, un
              hipo del proveedor sería una pérdida silenciosa. */}
          {canRetrySync(b) && (
            <section className="border-b p-4">
              <div className="space-y-2 rounded-sm bg-subtle p-3">
                <p className="text-sm text-text-2">
                  Esta cita quedó sin enlace: el proveedor no respondió.
                </p>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void run({ action: "retry_link" })}
                >
                  Reintentar enlace
                </Button>
              </div>
            </section>
          )}

          {/* Paso 3: su publicación en Google Calendar. Nunca bloquea la cita: si Google falla, se
              reintenta sola y, cuando se rinde, se ofrece reintentar desde aquí. */}
          {(() => {
            const sync = calendarSyncLine(b);
            if (!sync) return null;
            return (
              <section className="border-b p-4">
                <div
                  className={cn(
                    "space-y-2 rounded-sm p-3 text-sm",
                    sync.tone === "error" ? "bg-danger-tint text-danger-text" : "bg-subtle text-text-2"
                  )}
                >
                  <p>{sync.text}</p>
                  {sync.canRetry && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void run({ action: "retry_calendar_sync" })}
                    >
                      Reintentar en Google Calendar
                    </Button>
                  )}
                </div>
              </section>
            );
          })()}

          {rescheduling && (
            <Reschedule
              bookingId={b.id}
              today={today}
              busy={busy}
              onCancel={() => setRescheduling(false)}
              onPick={async (startUtc) => {
                if (await run({ action: "reschedule", startUtc })) {
                  setRescheduling(false);
                  onRescheduled(startUtc);
                }
              }}
            />
          )}

          {/* Mejora 1: un evento de Google cae encima de esta cita. Solo se avisa: la cita sigue en pie. */}
          {(() => {
            const conflict = googleConflictOf(b);
            if (!conflict) return null;
            return (
              <section className="border-b p-4">
                <div role="status" className="space-y-1 rounded-sm border border-warning-soft bg-warning-tint p-3 text-sm text-warning-text">
                  <p className="font-medium">Choca con tu Google Calendar</p>
                  <p>
                    Tienes un horario ocupado en Google de {timeInTz(conflict.startUtc, timezone)} a{" "}
                    {timeInTz(conflict.endUtc, timezone)}. La cita sigue en pie: reprográmala o libera ese horario en Google.
                  </p>
                </div>
              </section>
            );
          })()}

          {fromGoogle && (
            <section className="border-b p-4">
              <p className="rounded-sm bg-subtle p-3 text-sm text-text-2">
                Este tramo está ocupado en tu Google Calendar. Para liberarlo, mueve o borra el evento allí: Vocero
                lo actualiza solo en unos minutos (o con «Leer ahora» en Ajustes → Agenda).
              </p>
            </section>
          )}

          {error && (
            <p role="alert" className="mx-4 mt-4 rounded-sm bg-danger-tint px-3 py-2 text-sm text-danger-text">
              {error}
            </p>
          )}
        </div>

        {active && confirmingCancel && (
          <footer className="space-y-3 border-t p-4">
            <p className="text-sm font-medium">
              {isSession ? "¿Cancelar esta cita? Su horario queda libre." : "¿Quitar este bloqueo?"}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirmingCancel(false)}>
                Volver
              </Button>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => void run({ action: "cancel" }).then(() => setConfirmingCancel(false))}
              >
                {isSession ? "Sí, cancelar la cita" : "Sí, quitarlo"}
              </Button>
            </div>
          </footer>
        )}

        {active && !confirmingCancel && (
          <footer className="flex flex-wrap gap-2 border-t p-4">
            <Button
              size="sm"
              variant={rescheduling ? "default" : "secondary"}
              disabled={busy}
              onClick={() => setRescheduling((r) => !r)}
            >
              <CalendarClock className="h-3.5 w-3.5" /> Reprogramar
            </Button>
            {/* Un bloqueo no se "realiza" ni tiene quien falte: solo se mueve
                o se quita. */}
            {isSession && (
              <>
                {/* Para la recepción: el cliente confirmó por llamada o en persona. Si lo confirma por WhatsApp,
                    lo hace el flujo. Una vez confirmada no hay nada más que hacer aquí. */}
                {active && !isConfirmed(b) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void run({ action: "confirm" })}
                  >
                    Confirmar asistencia
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void run({ action: "status", status: "realizada" })}
                >
                  Realizada
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void run({ action: "status", status: "no_show" })}
                >
                  No asistió
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              className="text-danger-text"
              onClick={() => {
                setRescheduling(false);
                setConfirmingCancel(true);
              }}
            >
              {isSession ? "Cancelar cita" : "Quitar bloqueo"}
            </Button>
          </footer>
        )}
      </aside>
    </>
  );
}

/**
 * Los huecos libres de TODA la ventana del negocio, por día. Antes eran los 12
 * primeros —con citas de 30 min, «hoy por la tarde o mañana temprano»—.
 * Se piden al abrir, no en cada refresco: antes cada evento SSE (cada cita que
 * agendaba la IA) recalculaba la disponibilidad de toda la ventana aunque
 * nadie estuviera reprogramando.
 */
export function Reschedule({
  bookingId,
  today,
  busy,
  onCancel,
  onPick,
}: {
  bookingId: string;
  today: string;
  busy: boolean;
  onCancel: () => void;
  onPick: (startUtc: string) => void;
}) {
  const [slots, setSlots] = useState<DaySlot[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  // La hora tocada: no se mueve nada hasta confirmarla.
  const [pending, setPending] = useState<DaySlot | null>(null);
  // Todas las horas del día elegido (cada 5 min) y lo que se escribe para buscarlas.
  const [exact, setExact] = useState<{ day: string; slots: DaySlot[] } | null>(null);
  const [typed, setTyped] = useState("");
  const url = `/api/calendar/availability?bookingId=${encodeURIComponent(bookingId)}`;

  useEffect(() => {
    // Cerrar el panel (o cambiar de cita) cancela la consulta en vuelo.
    const abort = new AbortController();
    let alive = true;
    void (async () => {
      const res = await fetch(url, { signal: abort.signal }).catch(() => null);
      if (!alive) return;
      if (!res?.ok) {
        setFailed(true);
        setSlots([]);
        return;
      }
      const data = (await res.json().catch(() => null)) as { slots: DaySlot[] } | null;
      if (alive) setSlots(data?.slots ?? []);
    })();
    return () => {
      alive = false;
      abort.abort();
    };
  }, [url]);

  const days = useMemo(() => groupSlotsByDay(slots ?? []), [slots]);
  const selected = day ?? days[0]?.[0] ?? null;

  useEffect(() => {
    if (!selected) return;
    const abort = new AbortController();
    void fetch(`${url}&from=${selected}&to=${selected}&anyTime=1`, { signal: abort.signal })
      .then((res) => (res.ok ? (res.json() as Promise<{ slots: DaySlot[] }>) : null))
      .then((data) => data && setExact({ day: selected, slots: data.slots }))
      .catch(() => null);
    return () => abort.abort();
  }, [url, selected]);

  // Mientras llegan todas (o si fallan) se muestran las horas ya conocidas de ese día.
  const all = exact && exact.day === selected ? exact.slots : (days.find(([d]) => d === selected)?.[1] ?? []);
  const wanted = parseTimeInput(typed);
  const times = typed.trim()
    ? all.filter((s) => wanted.includes(parseTimeInput(s.time)[0] ?? -1))
    : all;

  return (
    <section className="space-y-3 border-b p-4" aria-label="Mover a">
      <div className="flex items-center justify-between">
        <p className="kicker">Mover a</p>
        <button
          type="button"
          onClick={onCancel}
          className="text-xs font-medium text-text-3 hover:text-foreground"
        >
          Cancelar
        </button>
      </div>

      {slots === null && <p className="text-sm text-text-3">Buscando huecos libres…</p>}
      {slots !== null && days.length === 0 && (
        <p className="text-sm text-text-3">
          {failed
            ? "No se pudo comprobar la disponibilidad. Intenta de nuevo."
            : "No hay huecos libres para mover esta cita."}
        </p>
      )}

      {pending && (
        <div className="space-y-3 rounded-sm bg-subtle p-3">
          <p className="text-sm">
            ¿Mover la cita al <span className="font-semibold">{longDayLabel(pending.dayIso)}</span> a las{" "}
            <span className="font-semibold">{pending.time}</span>?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setPending(null)}>
              Elegir otra hora
            </Button>
            <Button size="sm" disabled={busy} onClick={() => onPick(pending.startUtc)}>
              {busy ? "Moviendo…" : "Sí, mover"}
            </Button>
          </div>
        </div>
      )}

      {!pending && days.length > 0 && (
        <>
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label="Días con huecos">
            {days.map(([d]) => {
              const h = dayHeading(d);
              const prefix = d === today ? "Hoy" : d === addDaysISO(today, 1) ? "Mañana" : h.weekday;
              return (
                <button
                  key={d}
                  type="button"
                  data-day={d}
                  onClick={() => setDay(d)}
                  aria-pressed={d === selected}
                  className={cn(
                    "flex shrink-0 flex-col items-center rounded-md border px-2.5 py-1.5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft",
                    d === selected ? "border-brand bg-brand-tint text-brand-text" : "hover:bg-accent"
                  )}
                >
                  <span className="text-[11px] font-medium first-letter:uppercase">{prefix}</span>
                  <span className="text-sm font-semibold tabular-nums">
                    {h.day} {h.month}
                  </span>
                </button>
              );
            })}
          </div>
          <Input
            aria-label="Escribir la hora"
            placeholder="Escribe una hora (ej. 1045)"
            value={typed}
            maxLength={12}
            onChange={(e) => setTyped(e.target.value)}
          />
          {typed.trim() && times.length === 0 && (
            <p className="text-sm text-text-3">A esa hora no cabe. Se puede cada 5 min, en las horas de la lista.</p>
          )}
          <div
            className="grid max-h-56 grid-cols-3 gap-1.5 overflow-y-auto"
            role="group"
            aria-label="Horarios libres"
          >
            {times.map((s) => (
              <button
                key={s.startUtc}
                type="button"
                data-start={s.startUtc}
                disabled={busy}
                onClick={() => setPending(s)}
                className="rounded-md border px-1 py-1.5 font-mono text-[12.5px] transition-colors hover:border-brand hover:bg-brand-tint hover:text-brand-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft disabled:opacity-50"
              >
                {s.time}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
