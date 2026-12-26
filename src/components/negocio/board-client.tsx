"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CalendarOff, ChevronLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { DatePicker } from "@/components/ui/date-picker";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { NewBookingDialog } from "@/components/negocio/new-booking-dialog";
import { SaleDialog } from "@/components/negocio/sale-dialog";
import { StatCard } from "@/components/results/stat-card";
import { useEvents } from "@/components/use-events";
import { Reschedule } from "@/components/bookings/booking-drawer";
import { MoveConfirm, type MoveProposal } from "@/components/bookings/move-confirm";
import { CancelConfirm, type CancelProposal } from "@/components/bookings/cancel-confirm";
import { BoardGrid, BoardQueryContext } from "@/components/negocio/board-grid";
import { durationLabel, money } from "@/lib/salon/format";
import { loyaltyNotice } from "@/lib/loyalty";
import type { BoardBooking, BoardDto, RegisteredSaleDto } from "@/lib/salon/types";
import { longDayLabel } from "@/lib/time/calendar";
import { addDaysISO, dayIsoInTz, format12h, timeInTz } from "@/lib/time/slots";
import { cn } from "@/lib/utils";
import { SearchSelect } from "@/components/ui/search-select";
import { PAGE_CONTAINER } from "@/lib/page-container";
import { CREATE_EVENT_HREF } from "@/lib/artifacts";
import { bookingMatches, useCitasQuery } from "@/components/negocio/citas-tabs";
import { BookingAnswers } from "@/components/bookings/booking-answers";

/** La agenda se refresca sola cada minuto aunque no llegue ningún evento. */
const POLL_MS = 60_000;

/**
 * Módulo SALON — la agenda por sillas de un día.
 *
 * Eje vertical = tiempo real (`BoardGrid`); columnas = cada profesional
 * («silla») más las citas aún sin asignar. Cada celda dice si la silla está
 * libre, atendiendo a alguien o fuera de turno, y la última columna cuántos
 * cupos quedan en la franja.
 *
 * Se mantiene al día con el bus de eventos de la agenda (una cita nueva —
 * también la que agenda el agente— aparece sin recargar), con un respaldo cada
 * minuto y al volver a la pestaña.
 */
export function BoardClient({
  currency,
  timezone,
  today,
  initialDate,
  openNewOnLoad = false,
  openBookingId,
  canManage,
}: {
  currency: string;
  timezone: string;
  today: string;
  /** El día con el que abre (si no, hoy). */
  initialDate?: string;
  /** Llega desde «Agendar cita» del calendario: abre el formulario al cargar. */
  openNewOnLoad?: boolean;
  /** Llega desde una notificación: abre esa cita en cuanto la agenda carga. */
  openBookingId?: string;
  canManage: boolean;
}) {
  const [date, setDate] = useState(initialDate ?? today);
  const [board, setBoard] = useState<BoardDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pendingOpen = useRef<string | null>(openBookingId ?? null);
  const [chargeFor, setChargeFor] = useState<BoardBooking | null>(null);
  // «Agendar cita»: abierto desde el botón (vacío) o desde una celda libre (hora y silla puestas).
  const [newBooking, setNewBooking] = useState<{ startUtc?: string; staffId?: string } | null>(
    openNewOnLoad ? {} : null
  );
  const [notice, setNotice] = useState<string | null>(null);
  // Una cita soltada en otro sitio, a la espera de confirmación.
  const [move, setMove] = useState<MoveProposal | null>(null);
  const [cancelling, setCancelling] = useState<CancelProposal | null>(null);
  const ctrlRef = useRef<AbortController | null>(null);
  const dateRef = useRef(date);
  dateRef.current = date;

  const load = useCallback(
    async (day: string, silent: boolean) => {
      ctrlRef.current?.abort();
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      if (!silent) setLoading(true);
      try {
        const data = await apiFetch<BoardDto>(`/api/negocio/agenda?date=${day}`, {
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        setBoard(data);
        setError(null);
        setUpdatedAt(
          format12h(new Date(), timezone)
        );
      } catch (err) {
        if (ctrl.signal.aborted) return;
        // Un refresco silencioso que falla no borra lo que ya se ve.
        if (!silent || !board) setError(describeError(err));
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    // `board` solo se lee para decidir si mostrar el error de un refresco silencioso.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [timezone]
  );

  useEffect(() => {
    void load(date, false);
    return () => ctrlRef.current?.abort();
  }, [date, load]);

  const refresh = useCallback(() => void load(dateRef.current, true), [load]);

  useEvents({ onBookingUpdated: refresh, onReconnect: refresh });

  useEffect(() => {
    const id = setInterval(refresh, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const sessions = useMemo(() => board?.bookings.filter((b) => b.kind === "session") ?? [], [board]);
  const query = useCitasQuery().trim();
  const matchCount = useMemo(
    () => (query ? sessions.filter((b) => bookingMatches(query, b)).length : 0),
    [sessions, query]
  );
  // Sin profesional, o con uno que ya no tiene columna (desactivado): van aquí para que no desaparezcan.
  const unassigned = useMemo(
    () => sessions.filter((b) => !b.staffId || !board?.chairs.some((c) => c.id === b.staffId)),
    [sessions, board]
  );
  const showUnassigned = !!board && (unassigned.length > 0 || board.chairs.length === 0);

  const stats = useMemo(() => {
    if (!board) return null;
    const upcoming = board.slots.filter((s) => !s.past);
    const free = upcoming.reduce((n, s) => n + s.free, 0);
    const capacity = upcoming.reduce((n, s) => n + s.capacity, 0);
    const nowMs = Date.now();
    const current =
      board.nowTime === null
        ? null
        : (board.slots.find(
            (s) => Date.parse(s.startUtc) <= nowMs && nowMs < Date.parse(s.endUtc)
          ) ?? null);
    return { free, capacity, current };
  }, [board]);

  // La cita de una notificación se abre una sola vez, cuando ya está en el tablero.
  useEffect(() => {
    const id = pendingOpen.current;
    if (id && board?.bookings.some((b) => b.id === id)) {
      pendingOpen.current = null;
      setSelectedId(id);
    }
  }, [board]);

  const selected = board?.bookings.find((b) => b.id === selectedId) ?? null;
  // Si la cita seleccionada desapareció (se canceló en otra pantalla), se cierra sola.
  useEffect(() => {
    if (selectedId && board && !selected) setSelectedId(null);
  }, [selectedId, board, selected]);

  function onCharged(result: RegisteredSaleDto) {
    setChargeFor(null);
    setSelectedId(null);
    setNotice(
      `Cobrado: ${result.sale.customerName} · ${money(result.sale.amountCents, currency)} (${result.sale.itemName}).${loyaltyNotice(result)}`
    );
    refresh();
  }

  const isToday = date === today;

  return (
    <BoardQueryContext.Provider value={query || null}>
      <div className={`${PAGE_CONTAINER} space-y-4`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="icon"
                aria-label="Día anterior"
                onClick={() => setDate((d) => addDaysISO(d, -1))}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden />
              </Button>
              <Button variant="outline" size="sm" disabled={isToday} onClick={() => setDate(today)}>
                Hoy
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label="Día siguiente"
                onClick={() => setDate((d) => addDaysISO(d, 1))}
              >
                <ChevronRight className="h-4 w-4" aria-hidden />
              </Button>
            </div>
            <DatePicker ariaLabel="Elegir el día" value={date} onChange={setDate} className="w-40" />
            {/* Solo la primera letra: `capitalize` también pondría «De» en mayúscula. */}
            <h3 className="text-[15px] font-bold tracking-tight first-letter:uppercase">
              {longDayLabel(date)}
            </h3>
          </div>
          <div className="flex items-center gap-2">
            {updatedAt && (
              <span className="hidden text-xs text-text-3 sm:inline">Actualizado {updatedAt}</span>
            )}
            <Button
              variant="outline"
              size="icon"
              aria-label="Actualizar"
              disabled={loading}
              onClick={() => void load(date, false)}
            >
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden />
            </Button>
            {canManage && (
              <Link href={CREATE_EVENT_HREF} className={buttonVariants({ variant: "outline" })}>
                <Plus className="h-4 w-4" aria-hidden />
                Crear evento
              </Link>
            )}
            <Button onClick={() => setNewBooking({})} disabled={!board || !board.open}>
              <Plus className="h-4 w-4" aria-hidden />
              Agendar cita
            </Button>
          </div>
        </div>

        {notice && (
          <p
            role="status"
            className="rounded-md border border-success-soft bg-success-tint px-3 py-2.5 text-sm text-success-text"
          >
            {notice}
          </p>
        )}

        {error ? (
          <div className="rounded-lg border border-danger-soft bg-danger-tint p-4 text-sm text-danger-text">
            <p>{error}</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => void load(date, false)}>
              Reintentar
            </Button>
          </div>
        ) : !board ? (
          <div className="space-y-2" aria-busy aria-label="Cargando la agenda">
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-20 animate-pulse rounded-md border bg-subtle" />
              ))}
            </div>
            <div className="h-72 animate-pulse rounded-lg border bg-subtle" />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
              <StatCard label="Sillas activas" value={String(board.chairs.length)} hint="profesionales con agenda" />
              <StatCard
                label="Citas del día"
                value={String(sessions.length)}
                hint={unassigned.length > 0 ? `${unassigned.length} sin asignar` : "todas asignadas"}
              />
              <StatCard
                label="Cupos libres"
                value={stats ? String(stats.free) : "—"}
                hint={stats ? `de ${stats.capacity} en lo que resta del día` : undefined}
              />
              <StatCard
                label="Ahora"
                value={
                  stats?.current
                    ? `${stats.current.free} de ${stats.current.capacity}`
                    : "—"
                }
                hint={
                  stats?.current ? "sillas libres en esta franja" : isToday ? "fuera de horario" : "solo para hoy"
                }
              />
            </div>

            {board.chairs.length === 0 && (
              <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2.5 text-sm text-warning-text">
                Aún no hay profesionales dados de alta, así que la agenda tiene una sola silla.
                {canManage && (
                  <>
                    {" "}
                    <Link href="/equipo" className="font-semibold underline">
                      Agrégalos en Equipo
                    </Link>{" "}
                    para repartir las citas.
                  </>
                )}
              </p>
            )}

            {query && (
              <p className="text-xs text-text-3" aria-live="polite">
                {matchCount === 0
                  ? `Ninguna cita de este día coincide con «${query}».`
                  : `${matchCount} de ${sessions.length} cita${sessions.length === 1 ? "" : "s"} coincide${matchCount === 1 ? "" : "n"} con «${query}»; las demás se ven atenuadas.`}
              </p>
            )}

            {board.slots.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border-strong bg-card py-8">
                <EmptyState
                  icon={CalendarOff}
                  title="El negocio no abre este día"
                  description="No hay franjas en el horario del negocio. Cambia el día o ajusta el horario en Ajustes → Agenda."
                />
              </div>
            ) : (
              <BoardGrid
                board={board}
                unassigned={unassigned}
                showUnassigned={showUnassigned}
                onOpen={setSelectedId}
                onCancel={(booking) =>
                  setCancelling({
                    bookingId: booking.id,
                    title: `Cancelar la cita de ${booking.contact?.name ?? "este cliente"}`,
                    detail: `${booking.time}${booking.itemName ? ` · ${booking.itemName}` : ""}${
                      booking.staffId
                        ? ` · con ${board.chairs.find((c) => c.id === booking.staffId)?.name ?? "su profesional"}`
                        : ""
                    }`,
                  })
                }
                onBook={(startUtc, staffId) => setNewBooking({ startUtc, staffId })}
                onMove={(booking, startUtc, staffId, staffName) =>
                  setMove({
                    bookingId: booking.id,
                    startUtc,
                    staffId,
                    title: `Mover a las ${timeInTz(startUtc, board.timezone)}${staffName ? ` con ${staffName}` : ""}`,
                    detail: `${booking.contact?.name ?? "Cita sin nombre"} · hoy está a las ${booking.time}${
                      staffName || board.chairs.length === 0 ? "" : " · se asigna a quien esté libre"
                    }`,
                  })
                }
              />
            )}

            <Legend />
          </>
        )}

        {selected && selected.kind === "session" && board && (
          <BookingPanel
            key={selected.id}
            booking={selected}
            chairs={board.chairs}
            today={today}
            onMoved={(startUtc) => {
              setSelectedId(null);
              const day = dayIsoInTz(new Date(startUtc), board.timezone);
              setNotice(`Cita movida: ${longDayLabel(day)} a las ${timeInTz(startUtc, board.timezone)}.`);
              if (day === date) refresh();
              else setDate(day);
            }}
            onClose={() => setSelectedId(null)}
            onChanged={() => {
              setSelectedId(null);
              refresh();
            }}
            onCharge={() => setChargeFor(selected)}
          />
        )}

        {newBooking && board && (
          <NewBookingDialog
            board={board}
            currency={currency}
            initialStartUtc={newBooking.startUtc}
            initialStaffId={newBooking.staffId}
            onClose={() => setNewBooking(null)}
            onSaved={(message) => {
              setNewBooking(null);
              setNotice(message);
              refresh();
            }}
          />
        )}

        {cancelling && (
          <CancelConfirm
            cancel={cancelling}
            onClose={() => setCancelling(null)}
            onCancelled={() => {
              setNotice("Cita cancelada: su horario quedó libre.");
              setCancelling(null);
              setSelectedId(null);
              refresh();
            }}
          />
        )}

        {move && board && (
          <MoveConfirm
            move={move}
            onClose={() => setMove(null)}
            onMoved={() => {
              setNotice(`${move.title.replace("Mover", "Cita movida")}.`);
              setMove(null);
              refresh();
            }}
          />
        )}

        {chargeFor && (
          <SaleDialog
            currency={currency}
            canAdjustCommission={canManage}
            today={today}
            initial={{
              bookingId: chargeFor.id,
              contact: chargeFor.contact,
              staffId: chargeFor.staffId,
            }}
            onClose={() => setChargeFor(null)}
            onSaved={onCharged}
          />
        )}
      </div>
    </BoardQueryContext.Provider>
  );
}

function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-text-3" aria-label="Leyenda">
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="h-3 w-5 rounded-sm border border-brand-soft bg-brand-tint" />
        Cita agendada
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="h-3 w-5 rounded-sm border border-success-soft bg-success-tint" />
        Realizada o cobrada
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="booking-hatch h-3 w-5 rounded-sm border" />
        Fuera de turno o bloqueado
      </li>
      <li className="flex items-center gap-1.5">
        <span aria-hidden className="booking-past h-3 w-5 rounded-sm border" />
        Hora que ya pasó
      </li>
      <li>Haz clic en un hueco para agendar; arrastra una cita para moverla.</li>
    </ul>
  );
}

/* --------------------------- detalle de una cita --------------------------- */

function BookingPanel({
  booking,
  chairs,
  today,
  onClose,
  onChanged,
  onMoved,
  onCharge,
}: {
  booking: BoardBooking;
  chairs: BoardDto["chairs"];
  today: string;
  onClose: () => void;
  /** La cita se movió de hora: el tablero salta a su día. */
  onMoved: (startUtc: string) => void;
  onChanged: () => void;
  onCharge: () => void;
}) {
  const [staffId, setStaffId] = useState(booking.staffId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = staffId !== (booking.staffId ?? "");
  const [mode, setMode] = useState<"detail" | "reschedule" | "cancel">("detail");
  // Quién puede quedarse con la cita. `null` mientras llega; vacío = no se filtra (cita pasada o realizada).
  const [reasons, setReasons] = useState<Map<string, string | null> | null>(null);

  useEffect(() => {
    let alive = true;
    apiFetch<{ validated: boolean; options: { id: string; reason: string | null }[] }>(
      `/api/negocio/agenda/citas/${booking.id}/profesional`
    )
      .then((r) => alive && setReasons(new Map(r.options.map((o) => [o.id, o.reason]))))
      // Sin la lista se muestran todos: el servidor vuelve a validar al guardar.
      .catch(() => alive && setReasons(new Map()));
    return () => {
      alive = false;
    };
  }, [booking.id, booking.startUtc]);

  const choices = chairs.filter((c) => c.id === booking.staffId || !reasons?.get(c.id));
  const excluded = chairs.flatMap((c) => {
    const reason = c.id === booking.staffId ? null : reasons?.get(c.id);
    // Algunos motivos son de la franja («el negocio no atiende») y no nombran a nadie.
    return reason ? [{ id: c.id, reason: reason.startsWith(c.name) ? reason : `${c.name}: ${reason}` }] : [];
  });
  // Mover y cancelar: solo lo que sigue agendado y sin cobrar (el servidor lo vuelve a comprobar).
  const changeable = booking.status === "agendada" && !booking.sold;

  async function patch(body: Record<string, unknown>, done: () => void) {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/bookings/${booking.id}`, { method: "PATCH", json: body });
      done();
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  async function assign() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/negocio/agenda/citas/${booking.id}/profesional`, {
        method: "PUT",
        json: { staffId: staffId || null },
      });
      onChanged();
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  const canCharge = !booking.sold && ["agendada", "realizada"].includes(booking.status);

  return (
    <Modal
      title={booking.contact?.name ?? "Cita sin nombre"}
      description={`${booking.time} · ${durationLabel(booking.durationMinutes)}`}
      onClose={onClose}
      busy={busy}
      size="sm"
    >
      <dl className="space-y-2 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-text-3">Estado</dt>
          <dd>
            <Badge variant={booking.status === "realizada" ? "success" : "default"}>
              {booking.status === "realizada" ? "Realizada" : "Agendada"}
            </Badge>
            {booking.sold && (
              <Badge variant="success" className="ml-1.5">
                Cobrada
              </Badge>
            )}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-text-3">Origen</dt>
          <dd>{booking.source === "ai" ? "Agente de IA" : booking.source === "booking_link" ? "Enlace de reserva" : "Manual"}</dd>
        </div>
        {booking.notes && (
          <div className="flex justify-between gap-3">
            <dt className="text-text-3">Notas</dt>
            <dd className="max-w-[16rem] text-right">{booking.notes}</dd>
          </div>
        )}
      </dl>

      {booking.formAnswers.length > 0 && (
        <div className="mt-3 border-t pt-3">
          <BookingAnswers answers={booking.formAnswers} compact />
        </div>
      )}

      <div className="mt-4 space-y-1.5">
        <label htmlFor="bk-staff" className="text-sm font-medium">
          Atiende
        </label>
        <SearchSelect
          id="bk-staff"
          value={staffId}
          onChange={setStaffId}
          options={choices.map((c) => ({ value: c.id, label: c.name }))}
          emptyLabel="Sin asignar"
          searchPlaceholder="Buscar profesional…"
          disabled={busy || reasons === null}
        />
        {excluded.length > 0 && (
          <div className="text-xs text-text-3">
            <p>No pueden atender esta cita:</p>
            <ul className="list-disc pl-4">
              {excluded.map((e) => (
                <li key={e.id}>{e.reason}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {changeable && mode === "detail" && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setMode("reschedule")}>
            Reprogramar
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-danger-text"
            disabled={busy}
            onClick={() => setMode("cancel")}
          >
            Cancelar cita
          </Button>
        </div>
      )}

      {changeable && mode === "reschedule" && (
        <div className="mt-4 rounded-md border">
          <Reschedule
            bookingId={booking.id}
            today={today}
            busy={busy}
            onCancel={() => {
              setError(null);
              setMode("detail");
            }}
            onPick={(startUtc) => void patch({ action: "reschedule", startUtc }, () => onMoved(startUtc))}
          />
        </div>
      )}

      {changeable && mode === "cancel" && (
        <div className="mt-4 space-y-3 rounded-md border border-danger-soft bg-danger-tint p-3">
          <p className="text-sm font-medium text-danger-text">¿Cancelar esta cita? Su horario queda libre.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setMode("detail")}>
              Volver
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void patch({ action: "cancel" }, onChanged)}
            >
              Sí, cancelar la cita
            </Button>
          </div>
        </div>
      )}

      <ModalFooter error={error}>
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          Cerrar
        </Button>
        {canCharge && (
          <Button type="button" variant="outline" onClick={onCharge} disabled={busy || dirty}>
            Cobrar
          </Button>
        )}
        <Button type="button" onClick={() => void assign()} disabled={busy || !dirty}>
          {busy ? "Guardando…" : "Guardar profesional"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
