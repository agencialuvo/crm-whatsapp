"use client";

import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import { BadgeCheck, Bot, CalendarX2, CheckCircle2, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { bookingMatches } from "@/components/negocio/citas-tabs";
import { axisHeight, msAt, PX_PER_MIN, snapStart, yOf, type Row } from "@/lib/salon/board-layout";
import { categoryBlockStyle, resolveAppointmentTheme } from "@/lib/category-color";
import { durationLabel } from "@/lib/salon/format";
import type { BoardBooking, BoardDto, BoardSlot } from "@/lib/salon/types";
import { layoutOverlaps } from "@/lib/time/calendar";
import { timeInTz } from "@/lib/time/slots";
import { cn } from "@/lib/utils";

/**
 * El buscador de Citas en la vista por equipo: las citas que NO coinciden se atenúan en vez de ocultarse
 * (ocultarlas haría ver su hueco como un cupo libre). `null` = sin búsqueda.
 */
export const BoardQueryContext = createContext<string | null>(null);

/** Cuánto de lo ya pasado queda a la vista al abrir hoy: media hora de contexto. */
const PAST_PEEK_PX = 30 * PX_PER_MIN;

/** La columna de las citas sin profesional. */
const NONE = "__none";

type Column = { id: string; name: string; bookings: BoardBooking[] };
type Target = { column: string; startMs: number };

const startOf = (b: BoardBooking) => Date.parse(b.startUtc);
const endOf = (b: BoardBooking) => Date.parse(b.endUtc);
const movable = (b: BoardBooking) => b.status === "agendada" && !b.sold;

/**
 * Módulo SALON — el tablero por tiempo real: una columna por profesional, cada cita con el alto de sus minutos.
 * Las líneas de 30 min son solo guía: se agenda y se mueve cada 5 min.
 */
export function BoardGrid({
  board,
  unassigned,
  showUnassigned,
  onOpen,
  onBook,
  onMove,
  onCancel,
}: {
  board: BoardDto;
  /** Las citas sin columna propia (sin profesional o con uno inactivo). */
  unassigned: BoardBooking[];
  showUnassigned: boolean;
  onOpen: (id: string) => void;
  onBook: (startUtc: string, staffId?: string) => void;
  /** Se soltó una cita en otra hora o columna: falta confirmarlo. */
  onMove: (booking: BoardBooking, startUtc: string, staffId: string | undefined, staffName: string | null) => void;
  /** Se tocó la papelera de una cita: falta confirmar la cancelación. */
  onCancel: (booking: BoardBooking) => void;
}) {
  const tz = board.timezone;
  const rows = useMemo<Row[]>(
    () => board.slots.map((s) => ({ startMs: Date.parse(s.startUtc), endMs: Date.parse(s.endUtc) })),
    [board.slots]
  );
  const height = axisHeight(rows);
  const bufferMs = board.bufferMinutes * 60_000;

  const columns = useMemo<Column[]>(() => {
    const sessions = board.bookings.filter((b) => b.kind === "session");
    const chairs: Column[] = board.chairs.map((c) => ({
      id: c.id,
      name: c.name,
      bookings: sessions.filter((b) => b.staffId === c.id),
    }));
    return showUnassigned ? [...chairs, { id: NONE, name: "Sin asignar", bookings: unassigned }] : chairs;
  }, [board.chairs, board.bookings, unassigned, showUnassigned]);

  // Lo ya transcurrido, en píxeles del eje: 0 en un día futuro y todo el alto en uno pasado. La agenda se vuelve a
  // pedir cada minuto, así que el borde avanza solo.
  const pastPx = yOf(rows, Date.now());

  // Al abrir un día, la grilla se coloca en la hora actual (hoy) o al principio (otro día). Una sola vez por día:
  // el refresco de cada minuto no debe mover lo que alguien está mirando.
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolledDay = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || scrolledDay.current === board.date) return;
    scrolledDay.current = board.date;
    el.scrollTop = board.nowTime === null ? 0 : Math.max(0, yOf(rows, Date.now()) - PAST_PEEK_PX);
  }, [board.date, board.nowTime, rows]);

  const [dragging, setDragging] = useState<BoardBooking | null>(null);
  const [preview, setPreview] = useState<Target | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // En el celular hay que mantener presionado: deslizar sigue desplazando.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } })
  );

  /** Dónde caería la cita que se arrastra. */
  function targetOf(e: DragMoveEvent | DragEndEvent): Target | null {
    const booking = board.bookings.find((b) => b.id === e.active.id);
    const column = columns.find((c) => c.id === e.over?.id);
    if (!booking || !column) return null;
    const raw = msAt(rows, yOf(rows, startOf(booking)) + e.delta.y);
    const ends = column.bookings.filter((b) => b.id !== booking.id).map(endOf);
    return { column: column.id, startMs: snapStart({ ms: raw, ends, bufferMs, mode: "drag" }) };
  }

  function drop(e: DragEndEvent) {
    const booking = board.bookings.find((b) => b.id === e.active.id);
    const target = targetOf(e);
    setDragging(null);
    setPreview(null);
    if (!booking || !target) return;
    const source = columns.find((c) => c.bookings.some((b) => b.id === booking.id))?.id;
    // No se puede quitar el profesional arrastrando: eso se hace desde «Atiende».
    if (target.column === NONE && source !== NONE) return;
    if (target.column === source && target.startMs === startOf(booking)) return;
    const changed = target.column !== source && target.column !== NONE;
    const staff = board.chairs.find((c) => c.id === (changed ? target.column : booking.staffId));
    onMove(booking, new Date(target.startMs).toISOString(), changed ? target.column : undefined, staff?.name ?? null);
  }

  const template = `4rem repeat(${columns.length}, minmax(9rem, 1fr)) 5.5rem`;

  return (
    <DndContext
      id="board-dnd"
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={(e) => setDragging(board.bookings.find((b) => b.id === e.active.id) ?? null)}
      onDragMove={(e) => setPreview(targetOf(e))}
      onDragCancel={() => {
        setDragging(null);
        setPreview(null);
      }}
      onDragEnd={drop}
    >
      {/* Se desplaza dentro de su propia caja (en los dos ejes): así la cabecera y la columna de horas quedan fijas. */}
      <div
        ref={scrollRef}
        className="max-h-[max(22rem,calc(100dvh-12rem))] overflow-auto rounded-lg border border-border-strong bg-card shadow-sm"
      >
        {/* El ancho mínimo real de las columnas: con muchos profesionales, la cabecera y «Hora» no se cortan. */}
        <div className="text-sm" style={{ minWidth: `max(640px, calc(${columns.length} * 9rem + 9.5rem))` }}>
          <div
            className="sticky top-0 z-40 grid border-b bg-subtle text-xs font-semibold text-text-2"
            style={{ gridTemplateColumns: template }}
          >
            <span className="sticky left-0 z-30 bg-subtle px-3 py-2.5">Hora</span>
            {columns.map((c) => (
              <span key={c.id} className={cn("truncate border-l px-3 py-2.5", c.id === NONE && "text-text-3")}>
                {c.name}
              </span>
            ))}
            <span className="border-l px-3 py-2.5 text-right">Cupos</span>
          </div>

          <div className="grid" style={{ gridTemplateColumns: template }}>
            <div className="sticky left-0 z-30 bg-card" style={{ height }}>
              {board.slots.map((s, i) => (
                <span
                  key={s.startUtc}
                  className={cn(
                    "absolute inset-x-0 px-2 pt-0.5 font-mono text-[11px] tabular-nums text-text-2",
                    i > 0 && "border-t"
                  )}
                  style={{ top: yOf(rows, rows[i]!.startMs) }}
                >
                  {s.time}
                </span>
              ))}
            </div>

            {columns.map((column) => (
              <GridColumn
                key={column.id}
                column={column}
                board={board}
                rows={rows}
                height={height}
                pastPx={pastPx}
                preview={preview?.column === column.id ? preview.startMs : null}
                previewMinutes={dragging?.durationMinutes ?? 0}
                onOpen={onOpen}
                onBook={onBook}
                onCancel={onCancel}
              />
            ))}

            <div className="relative border-l" style={{ height }}>
              {board.slots.map((s, i) => (
                <div
                  key={s.startUtc}
                  className={cn("absolute inset-x-0 px-2 pt-1 text-right", i > 0 && "border-t", s.past && "opacity-60")}
                  style={{ top: yOf(rows, rows[i]!.startMs) }}
                >
                  <Capacity slot={s} />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="rounded-sm border border-brand bg-brand-tint px-2 py-1 text-xs text-brand-text shadow-pop">
            <span className="block truncate font-semibold">{dragging.contact?.name ?? "Sin nombre"}</span>
            {preview && (
              <span className="block tabular-nums">
                {timeInTz(new Date(preview.startMs).toISOString(), tz)}
                {preview.column !== NONE && ` · ${columns.find((c) => c.id === preview.column)?.name ?? ""}`}
              </span>
            )}
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function Capacity({ slot }: { slot: BoardSlot }) {
  if (slot.blocked) return <Badge variant="secondary">Bloqueado</Badge>;
  if (slot.outside) return <Badge variant="secondary">Cerrado</Badge>;
  if (slot.capacity === 0) return <Badge variant="secondary">Sin equipo</Badge>;
  return (
    <Badge variant={slot.free > 0 ? "success" : "destructive"}>
      {slot.free}/{slot.capacity}
    </Badge>
  );
}

function GridColumn({
  column,
  board,
  rows,
  height,
  pastPx,
  preview,
  previewMinutes,
  onOpen,
  onBook,
  onCancel,
}: {
  column: Column;
  board: BoardDto;
  rows: Row[];
  height: number;
  /** Hasta dónde llega lo ya transcurrido de este día. */
  pastPx: number;
  preview: number | null;
  previewMinutes: number;
  onOpen: (id: string) => void;
  onBook: (startUtc: string, staffId?: string) => void;
  onCancel: (booking: BoardBooking) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column.id });
  const [hover, setHover] = useState<number | null>(null);
  const chair = column.id === NONE ? null : column.id;

  // Bloqueos del negocio (todas las columnas) y lo ocupado del calendario de ESTE profesional.
  const blocks = board.bookings.filter((b) => b.kind === "block" && (!b.staffId || b.staffId === chair));

  /** La hora que se agendaría en ese punto, o `null` si ahí no se puede. El servidor vuelve a validar. */
  function freeStartAt(y: number): number | null {
    const raw = msAt(rows, y);
    const ms = snapStart({
      ms: raw,
      ends: column.bookings.map(endOf),
      bufferMs: board.bufferMinutes * 60_000,
      mode: "click",
    });
    const slot = board.slots.find((s) => Date.parse(s.startUtc) <= ms && ms < Date.parse(s.endUtc));
    if (!slot || slot.outside || ms < Date.now()) return null;
    if (chair && !slot.workingStaffIds.includes(chair)) return null;
    if (blocks.some((b) => startOf(b) <= ms && ms < endOf(b))) return null;
    // Con equipo, «Sin asignar» admite varias a la vez; sin equipo es la única silla.
    const oneSeat = !!chair || board.chairs.length === 0;
    if (oneSeat && column.bookings.some((b) => startOf(b) <= ms && ms < endOf(b))) return null;
    return ms;
  }

  const placed = layoutOverlaps(
    column.bookings.map((booking) => ({ booking, startMin: startOf(booking) / 60_000, endMin: endOf(booking) / 60_000 }))
  );
  const offsetY = (e: React.MouseEvent<HTMLDivElement>) => e.clientY - e.currentTarget.getBoundingClientRect().top;
  const timeOf = (ms: number) => timeInTz(new Date(ms).toISOString(), board.timezone);

  return (
    <div
      ref={setNodeRef}
      aria-label={`Agenda de ${column.name}`}
      className={cn("relative cursor-pointer border-l", isOver && "bg-brand-tint/40")}
      style={{ height }}
      onMouseMove={(e) => {
        // Sobre una cita no se propone nada.
        const next = e.target === e.currentTarget ? freeStartAt(offsetY(e)) : null;
        if (next !== hover) setHover(next);
      }}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => {
        const ms = freeStartAt(offsetY(e));
        if (ms !== null) onBook(new Date(ms).toISOString(), chair ?? undefined);
      }}
    >
      {/* Fondo: líneas guía y tramos en que no se atiende. No capturan el puntero. */}
      {board.slots.map((s, i) => {
        const offShift = !!chair && !s.workingStaffIds.includes(chair);
        const label = s.outside ? "Fuera de horario" : offShift ? "Fuera de turno" : null;
        const previous = board.slots[i - 1];
        const sameAsPrevious =
          !!previous &&
          (s.outside ? !!previous.outside : offShift && !!chair && !previous.workingStaffIds.includes(chair));
        return (
          <div
            key={s.startUtc}
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-x-0 px-2 pt-0.5 text-xs text-text-3",
              i > 0 && "border-t",
              // Lo ya pasado se raya una sola vez (`booking-past`): dos tramas encima se ven sucias.
              label && !s.past && "booking-hatch",
              s.past && "opacity-50"
            )}
            style={{ top: yOf(rows, rows[i]!.startMs), height: ((rows[i]!.endMs - rows[i]!.startMs) / 60_000) * PX_PER_MIN }}
          >
            {label && !sameAsPrevious ? label : null}
          </div>
        );
      })}

      {pastPx > 0 && (
        <div aria-hidden className="booking-past pointer-events-none absolute inset-x-0 top-0" style={{ height: pastPx }} />
      )}

      {blocks.map((b) => {
        const top = yOf(rows, startOf(b));
        const size = yOf(rows, endOf(b)) - top;
        if (size <= 0) return null;
        return (
          <div
            key={b.id}
            className="booking-hatch pointer-events-none absolute inset-x-0 overflow-hidden px-2 pt-0.5 text-xs text-text-2"
            style={{ top, height: size }}
          >
            {b.staffId ? "Ocupado en Google" : `Bloqueo${b.notes ? `: ${b.notes}` : ""}`}
          </div>
        );
      })}

      {placed.map((p) => {
        const top = yOf(rows, startOf(p.booking));
        return (
          <Chip
            key={p.booking.id}
            booking={p.booking}
            timezone={board.timezone}
            onOpen={onOpen}
            onCancel={onCancel}
            style={{
              top: top + 1,
              height: Math.max(18, yOf(rows, endOf(p.booking)) - top - 2),
              left: `calc(${(p.col / p.cols) * 100}% + 2px)`,
              width: `calc(${100 / p.cols}% - 4px)`,
            }}
          />
        );
      })}

      {preview !== null && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0.5 z-20 rounded-sm border-2 border-dashed border-brand"
          style={{ top: yOf(rows, preview), height: previewMinutes * PX_PER_MIN }}
        />
      )}

      {hover !== null && preview === null && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 z-20 border-t border-dashed border-success"
          style={{ top: yOf(rows, hover) }}
        >
          <span className="rounded-b-sm bg-success-tint px-1.5 text-[11px] tabular-nums text-success-text">
            + {timeOf(hover)}
          </span>
        </div>
      )}
    </div>
  );
}

/** Una cita dentro de su columna: quién, qué y de qué hora a qué hora. */
function Chip({
  booking,
  timezone,
  style,
  onOpen,
  onCancel,
}: {
  booking: BoardBooking;
  timezone: string;
  style: React.CSSProperties & { height: number };
  onOpen: (id: string) => void;
  onCancel: (booking: BoardBooking) => void;
}) {
  const name = booking.contact?.name ?? "Sin nombre";
  const endTime = timeInTz(booking.endUtc, timezone);
  const query = useContext(BoardQueryContext);
  const dimmed = query !== null && !bookingMatches(query, booking);
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: booking.id, disabled: !movable(booking) });
  const compact = style.height < 40;
  // El color sale de la CATEGORÍA del servicio; se recalcula solo si la cita cambia de servicio (llega otra `categoryColor`).
  const theme = resolveAppointmentTheme(booking);

  // La papelera solo para lo que se puede cancelar: agendada y sin cobrar (el servidor lo vuelve a comprobar).
  const cancellable = movable(booking);

  // Un `<button>` no puede llevar otro dentro: la cita y su papelera son hermanas dentro de un contenedor.
  return (
    <div
      className={cn("group absolute z-10", (dimmed || isDragging) && "opacity-30")}
      style={style}
    >
      <button
        ref={setNodeRef}
        type="button"
        {...listeners}
        onClick={(e) => {
          e.stopPropagation();
          onOpen(booking.id);
        }}
        aria-label={`${name}, ${booking.time} a ${endTime}, ${durationLabel(booking.durationMinutes)}${booking.itemName ? `, ${booking.itemName}` : ""}${booking.sold ? ", cobrada" : ""}${booking.googleConflict ? ", choca con tu Google Calendar" : ""}`}
        className={cn(
          "flex h-full w-full items-start gap-1.5 overflow-hidden rounded-sm border px-2 text-left text-xs leading-tight transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          compact ? "items-center py-0" : "py-1",
          cancellable && "pr-7",
          "hover:brightness-[0.97]",
          // El ESTADO no pisa la categoría: lo realizado o cobrado se marca con un icono, no con otro color.
          movable(booking) && "cursor-grab"
        )}
        style={categoryBlockStyle(theme)}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">
            {name}
            {compact && <span className="font-normal opacity-80"> · {booking.time}</span>}
          </span>
          {!compact && (
            <>
              {booking.itemName && <span className="block truncate text-[11px]">{booking.itemName}</span>}
              <span className="block truncate text-[11px] opacity-80">
                {booking.time}–{endTime} · {durationLabel(booking.durationMinutes)}
              </span>
            </>
          )}
        </span>
        {booking.source === "ai" && <Bot className="h-3.5 w-3.5 shrink-0" aria-label="Agendada por el agente" />}
        {booking.sold ? (
          <BadgeCheck className="h-3.5 w-3.5 shrink-0" aria-label="Cobrada" />
        ) : (
          booking.status === "realizada" && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-label="Realizada" />
        )}
        {booking.googleConflict && (
          <CalendarX2 className="h-3.5 w-3.5 shrink-0 text-warning-text" aria-label="Choca con tu Google Calendar" />
        )}
      </button>
      {cancellable && (
        <button
          type="button"
          // No arrastra ni abre el panel: solo pide confirmar la cancelación.
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onCancel(booking);
          }}
          aria-label={`Cancelar la cita de ${name}`}
          title="Cancelar cita"
          className={cn(
            "absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-sm text-current",
            "opacity-70 transition-opacity hover:bg-danger-tint hover:text-danger-text hover:opacity-100",
            "focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            compact && "top-1/2 -translate-y-1/2"
          )}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}
