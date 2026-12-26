"use client";

import { useCallback, useMemo, useState } from "react";
import { CalendarCheck, CheckCircle2, Clock, MapPin, Phone, UserRound, Video, XCircle } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { apiErrorStatus, apiFetch, describeError } from "@/components/negocio/api";
import { cn } from "@/lib/utils";
import type { ManagedBookingView } from "@/lib/booking-manage";
import type { PublicDay } from "@/server/agenda/event-types";
import { PaymentPending } from "@/components/reservar/payment-pending";

type Options = { timezone: string; days: PublicDay[] };

/** «mié 14 may» a partir de un día del negocio (AAAA-MM-DD): se formatea en UTC para no correr el día. */
function dayLabel(date: string): string {
  return new Intl.DateTimeFormat("es", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(".", "");
}

type Mode = "view" | "confirm_cancel" | "pick";

/**
 * Enlaces de reserva (Paso 3) — la cita del cliente: sus datos, y cancelar o reprogramar mientras el evento lo permita y esté
 * dentro del plazo. Si no se puede, el motivo se dice con claridad y se le pide hablar con el negocio.
 */
export function ManagedBookingClient({ token, initial }: { token: string; initial: ManagedBookingView }) {
  const base = `/api/reservar/cita/${encodeURIComponent(token)}`;
  const [view, setView] = useState(initial);
  const [mode, setMode] = useState<Mode>("view");
  const [options, setOptions] = useState<Options | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [slot, setSlot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const slots = useMemo(() => options?.days.find((d) => d.date === day)?.slots ?? [], [options, day]);

  const loadOptions = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ booking: ManagedBookingView } & Options>(`${base}?days=1`);
      setView(res.booking);
      if (!res.booking.canReschedule) {
        setMode("view");
        return;
      }
      setOptions({ timezone: res.timezone, days: res.days });
      setDay((d) => (d && res.days.some((x) => x.date === d) ? d : (res.days[0]?.date ?? null)));
      setSlot(null);
      setMode("pick");
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }, [base]);

  async function act(body: Record<string, unknown>, okNotice: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ booking: ManagedBookingView }>(base, { method: "POST", json: body });
      setView(res.booking);
      setMode("view");
      setNotice(okNotice);
    } catch (err) {
      const status = apiErrorStatus(err);
      setError(status === 409 ? describeError(err) : describeError(err));
      // El hueco se ocupó o cambió la regla: se vuelve a leer lo vigente.
      if (status === 409 && body.action === "reschedule") void loadOptions();
    } finally {
      setBusy(false);
    }
  }

  const cancelled = view.status === "cancelada";
  // Paso 4: una reserva que espera su pago aún no está cerrada (se puede soltar), pero tampoco es una cita confirmada.
  const awaitingPayment = view.status === "pendiente_pago";
  const closed = view.status !== "agendada" && !awaitingPayment;
  const payExpired = cancelled && view.payment?.status === "expired";
  // El contador llegó a cero: se vuelve a leer el estado real (el servidor ya soltó el horario).
  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch<{ booking: ManagedBookingView }>(base);
      setView(res.booking);
    } catch {
      /* la pantalla ya avisa que se acabó el tiempo */
    }
  }, [base]);
  const rebook = view.orgSlug && view.eventSlug ? `/reservar/${encodeURIComponent(view.orgSlug)}/${encodeURIComponent(view.eventSlug)}` : null;

  return (
    <div className="rounded-xl border bg-card p-5 shadow-sm sm:p-6">
      <p className="text-xs font-semibold uppercase tracking-wide text-text-3">{view.organizationName}</p>
      <div className="mt-1 flex items-center gap-2">
        {cancelled ? <XCircle className="h-6 w-6 text-danger-text" aria-hidden /> : awaitingPayment ? <Clock className="h-6 w-6 text-warning-text" aria-hidden /> : <CheckCircle2 className="h-6 w-6 text-success-text" aria-hidden />}
        <h1 className="text-xl font-bold">
          {payExpired
            ? "Se acabó el tiempo para pagar"
            : cancelled
              ? "Tu cita fue cancelada"
              : awaitingPayment
                ? "Tu reserva espera el pago"
                : closed
                  ? "Tu cita ya no está vigente"
                  : "Tu cita"}
        </h1>
      </div>
      <p className="mt-1 text-sm text-text-3">{view.eventName}</p>

      {notice && <p role="status" className="mt-3 rounded-lg bg-success-bg px-3 py-2 text-sm text-success-text">{notice}</p>}

      <dl className={cn("mt-4 space-y-2 text-sm", cancelled && "opacity-60")}>
        <div className="flex gap-2"><CalendarCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd className="font-semibold first-letter:uppercase">{view.label}, {view.time}</dd></div>
        <div className="flex gap-2"><Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>{view.durationMinutes} min · hora de {view.timezone.replace(/_/g, " ")}</dd></div>
        {view.locationText && <div className="flex gap-2"><MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>{view.locationText}</dd></div>}
        {view.callPhone && <div className="flex gap-2"><Phone className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>{view.callPhone}</dd></div>}
        {view.meetingLink && !closed && (
          <div className="flex gap-2"><Video className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd><a className="text-primary underline" href={view.meetingLink} target="_blank" rel="noopener noreferrer">{view.meetingLink}</a></dd></div>
        )}
        {view.staffName && <div className="flex gap-2"><UserRound className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><dd>Te atiende {view.staffName}</dd></div>}
      </dl>

      {view.answers.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold">Tus respuestas</summary>
          <ul className="mt-2 space-y-1 text-text-2">
            {view.answers.map((a) => (
              <li key={a.label}><span className="font-medium">{a.label}:</span> {a.display}</li>
            ))}
          </ul>
        </details>
      )}

      {awaitingPayment && view.payment?.status === "pending" && <PaymentPending payment={view.payment} onExpired={() => void refresh()} />}
      {view.status === "agendada" && view.payment?.status === "paid" && (
        <p className="mt-3 rounded-lg bg-success-bg px-3 py-2 text-sm text-success-text">
          Pago confirmado: {view.payment.modeLabel.toLowerCase()} de {view.payment.amountLabel}.
        </p>
      )}
      {payExpired && (
        <p className="mt-3 text-sm text-text-2">Tu horario se liberó para otras personas. Si todavía quieres la cita, elige uno nuevo.</p>
      )}

      {error && <p role="alert" className="mt-3 text-sm text-danger-text">{error}</p>}

      {!closed && mode === "view" && (
        <section className="mt-5 space-y-2" aria-label="Cambios en tu cita">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="button" disabled={!view.canReschedule || busy} onClick={() => void loadOptions()} className="flex-1">Reprogramar</Button>
            <Button type="button" variant="outline" disabled={!view.canCancel || busy} onClick={() => setMode("confirm_cancel")} className="flex-1">{awaitingPayment ? "Soltar mi reserva" : "Cancelar cita"}</Button>
          </div>
          {/* Cuando no se puede, se dice por qué (y que hable con el negocio), sin esconder los botones. */}
          {!view.canReschedule && view.rescheduleMessage && <p className="text-sm text-text-3">{view.rescheduleMessage}</p>}
          {!view.canCancel && view.cancelMessage && view.cancelMessage !== view.rescheduleMessage && <p className="text-sm text-text-3">{view.cancelMessage}</p>}
          {!awaitingPayment && (view.canReschedule || view.canCancel) && <p className="text-xs text-text-3">Plazo para cambios: hasta el {view.deadlineLabel}</p>}
        </section>
      )}

      {mode === "confirm_cancel" && (
        <section className="mt-5 rounded-lg border border-danger-text/40 p-3" role="alertdialog" aria-labelledby="cancel-q">
          <h2 id="cancel-q" className="text-sm font-bold">¿Seguro que quieres cancelar tu cita?</h2>
          <p className="mt-1 text-sm text-text-3">Se liberará el horario y no podrás deshacerlo desde aquí.</p>
          <div className="mt-3 flex gap-2">
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void act({ action: "cancel" }, "Tu cita fue cancelada.")}>{busy ? "Cancelando…" : "Sí, cancelar"}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setMode("view")}>Conservar mi cita</Button>
          </div>
        </section>
      )}

      {mode === "pick" && options && (
        <section className="mt-5 space-y-4" aria-label="Elige un nuevo horario">
          {options.days.length === 0 ? (
            <p className="text-sm text-text-3">Por ahora no hay otros horarios disponibles. Conserva tu cita o escríbele al negocio.</p>
          ) : (
            <>
              <div>
                <h2 className="mb-2 text-sm font-bold">Elige el nuevo día</h2>
                <div className="flex gap-2 overflow-x-auto pb-1" role="radiogroup" aria-label="Día">
                  {options.days.map((d) => (
                    <button key={d.date} type="button" role="radio" aria-checked={d.date === day} onClick={() => { setDay(d.date); setSlot(null); }}
                      className={cn("shrink-0 rounded-lg border px-3 py-2 text-sm capitalize", d.date === day ? "border-primary bg-primary text-primary-foreground" : "border-border-strong hover:border-foreground")}>
                      {dayLabel(d.date)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <h2 className="mb-2 text-sm font-bold">Elige la hora <span className="font-normal text-text-3">(hora de {options.timezone.replace(/_/g, " ")})</span></h2>
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Hora">
                  {slots.map((s) => (
                    <button key={s.startUtc} type="button" role="radio" aria-checked={s.startUtc === slot} onClick={() => setSlot(s.startUtc)}
                      className={cn("min-h-9 rounded-lg border px-3 text-sm", s.startUtc === slot ? "border-primary bg-primary text-primary-foreground" : "border-border-strong hover:border-foreground")}>
                      {s.time}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          <div className="flex gap-2">
            <Button type="button" disabled={!slot || busy} onClick={() => slot && void act({ action: "reschedule", startUtc: slot }, "Listo: tu cita fue reprogramada.")}>{busy ? "Moviendo…" : "Confirmar nuevo horario"}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setMode("view")}>Volver</Button>
          </div>
        </section>
      )}

      {cancelled && rebook && (
        <a href={rebook} className={cn(buttonVariants({ variant: "outline" }), "mt-5 w-full")}>Reservar otro horario</a>
      )}
    </div>
  );
}
