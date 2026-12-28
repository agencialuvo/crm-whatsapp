import { asc, desc, eq, gte, inArray, lt } from "drizzle-orm";
import type { CategoryColorMode } from "@/lib/category-color";
import { categoryColorMap, colorOfCategory } from "@/server/business/category-colors";
import { parseStoredAnswers, type FormAnswerItem } from "@/lib/event-form";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import type { DateRange } from "@/lib/time/calendar";
import { addDaysISO, partsInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { getSettings, type CalendarSettings } from "@/server/agenda/settings";
import type { TeamPayment } from "@/lib/booking-payment";
import { paymentsByBooking } from "@/server/agenda/booking-payment";

/** 015 — Listado de citas para la UI, con la hora en la zona del negocio. */

export type BookingListItem = {
  id: string;
  kind: "session" | "block";
  status: "agendada" | "realizada" | "no_show" | "cancelada" | "pendiente_pago";
  source: "manual" | "ai" | "booking_link";
  scheduledAtUtc: string;
  durationMinutes: number;
  date: string;
  time: string;
  weekday: string;
  contact: { id: string; name: string } | null;
  conversationId: string | null;
  /** Con qué conector nació la entrega de esta cita. */
  connector: string | null;
  meetingLink: string | null;
  /** El proveedor falló al crear la reunión: se puede reintentar. */
  linkPending: boolean;
  isTest: boolean;
  notes: string | null;
  /** Paso 2 de enlaces de reserva: las respuestas del formulario del evento (vacío si no hubo). */
  formAnswers: FormAnswerItem[];
  /** Paso 3 de enlaces de reserva: quién y cuándo la creó, movió o canceló (solo citas por enlace; vacío en las demás). */
  changes: { kind: "created" | "rescheduled" | "cancelled"; actor: "client" | "team" | "system"; fromAt: string | null; toAt: string | null; createdAt: string }[];
  /** Paso 4 (pagos): el cobro de una reserva por enlace de un evento que cobra (null = sin cobro). */
  payment: TeamPayment | null;
  /** Paso 4: hasta cuándo retiene el hueco una reserva `pendiente_pago`. */
  holdExpiresAt: string | null;
  /** Paso 4: `google` = bloqueo traído de Google Calendar (se cambia allí, no aquí); null = propio. */
  busySource: "google" | null;
  /** Mejora 1: el tramo ocupado en Google Calendar que se pisa con esta cita (null = sin choque). */
  googleConflict: { startUtc: string; endUtc: string } | null;
  /** Cuándo se confirmó la asistencia; null = sin confirmar. */
  confirmedAt: string | null;
  /** Color de la categoría del servicio de la cita en la agenda (null = sin categoría o sin color: neutro). */
  categoryColor: { hex: string; mode: CategoryColorMode } | null;
  /**
   * Paso 3 — Su publicación en Google Calendar: null si no aplica (sincronización apagada, prueba o
   * bloqueo). `error` con su motivo y si se volverá a intentar sola.
   */
  calendarSync: {
    status: "pending" | "synced" | "error";
    error: string | null;
    willRetry: boolean;
    syncedAt: string | null;
  } | null;
};

/** Tope del listado sin rango: el de siempre, que leen los guiones E2E. */
export const LIST_LIMIT = 200;

/**
 * 215 — Tope de una consulta por rango. No es un límite del producto (92 días
 * de un negocio con 30 citas diarias son 2 760): es el seguro contra una
 * respuesta de megas. Si se alcanza, la respuesta lo dice (`truncated`) en vez
 * de esconder citas como hacía el tope de 200.
 */
export const RANGE_LIMIT = 3000;

/**
 * Cuánto mira hacia atrás la consulta por rango. La API acepta bloqueos de
 * hasta 600 minutos: uno que empezó a las 20:00 del día anterior al rango
 * sigue ocupando su madrugada y la rejilla lo tiene que pintar.
 */
const LOOKBACK_MS = 26 * 3_600_000;

type Row = {
  booking: typeof schema.booking.$inferSelect;
  contactId: string | null;
  contactName: string | null;
  /** Categoría del servicio de la cita (para su color en la agenda). */
  serviceCategory: string | null;
};

function baseQuery() {
  return getDb()
    .select({
      booking: schema.booking,
      contactId: schema.contact.id,
      contactName: schema.contact.name,
      serviceCategory: schema.service.category,
    })
    .from(schema.booking)
    .leftJoin(schema.contact, eq(schema.booking.contactId, schema.contact.id))
    .leftJoin(schema.service, eq(schema.booking.serviceId, schema.service.id));
}

/** Las últimas 200 citas: el listado de siempre, para quien no pide rango. */
export async function listBookings(
  organizationId: string,
  settings?: CalendarSettings
): Promise<BookingListItem[]> {
  const resolved = settings ?? (await getSettings(organizationId));
  const rows = await baseQuery()
    .where(scoped(schema.booking.organizationId, organizationId))
    .orderBy(desc(schema.booking.scheduledAt))
    .limit(LIST_LIMIT);
  return withExtras(organizationId, await withCategoryColors(organizationId, rows, resolved.timezone));
}

/** El historial de cambios (Paso 3) y el cobro (Paso 4) de las citas por enlace de una lista. */
async function withExtras(organizationId: string, items: BookingListItem[]): Promise<BookingListItem[]> {
  const withHistory = await withChanges(organizationId, items);
  const linked = withHistory.filter((i) => i.source === "booking_link");
  if (linked.length === 0) return withHistory;
  const holds = new Map(linked.map((i) => [i.id, i.holdExpiresAt ? new Date(i.holdExpiresAt) : null] as const));
  const payments = await paymentsByBooking(organizationId, [...holds.keys()], holds);
  return withHistory.map((i) => (payments.has(i.id) ? { ...i, payment: payments.get(i.id)! } : i));
}

/** Paso 3: el historial de cambios de las citas por enlace de la lista (una sola consulta, por organización). */
async function withChanges(organizationId: string, items: BookingListItem[]): Promise<BookingListItem[]> {
  const ids = items.filter((i) => i.source === "booking_link").map((i) => i.id);
  if (ids.length === 0) return items;
  const rows = await getDb()
    .select()
    .from(schema.bookingChange)
    .where(scoped(schema.bookingChange.organizationId, organizationId, inArray(schema.bookingChange.bookingId, ids)))
    .orderBy(asc(schema.bookingChange.createdAt), asc(schema.bookingChange.id));
  const byBooking = new Map<string, BookingListItem["changes"]>();
  for (const r of rows) {
    const list = byBooking.get(r.bookingId) ?? [];
    list.push({
      kind: r.kind,
      actor: r.actor,
      fromAt: r.fromAt ? r.fromAt.toISOString() : null,
      toAt: r.toAt ? r.toAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    });
    byBooking.set(r.bookingId, list);
  }
  return items.map((i) => (byBooking.has(i.id) ? { ...i, changes: byBooking.get(i.id)! } : i));
}

/**
 * 215 — Las citas que TOCAN un rango de días en la zona del negocio, en orden.
 *
 * `from`/`to` son fechas de calendario inclusivas; el corte se hace a la
 * medianoche del negocio, no a la de UTC (con cortes en UTC, lo que pasa
 * después de las 18:00 en México caería en la columna del día siguiente).
 */
export async function listBookingsInRange(
  organizationId: string,
  range: DateRange,
  settings?: CalendarSettings
): Promise<{ bookings: BookingListItem[]; truncated: boolean }> {
  const resolved = settings ?? (await getSettings(organizationId));
  const tz = resolved.timezone;
  // Fechas ya validadas (`parseRangeQuery`): la conversión no puede fallar.
  const start = zonedWallClockToUtc(range.from, "00:00", tz)!;
  const end = zonedWallClockToUtc(addDaysISO(range.to, 1), "00:00", tz)!;

  const rows = await baseQuery()
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        gte(schema.booking.scheduledAt, new Date(start.getTime() - LOOKBACK_MS)),
        lt(schema.booking.scheduledAt, end)
      )
    )
    .orderBy(asc(schema.booking.scheduledAt))
    .limit(RANGE_LIMIT);

  // De lo que empezó el día anterior, solo lo que sigue ocupando el rango.
  const inRange = rows.filter(
    (r) =>
      r.booking.scheduledAt.getTime() + r.booking.durationMinutes * 60_000 >
      start.getTime()
  );
  return {
    bookings: await withExtras(organizationId, await withCategoryColors(organizationId, inRange, tz)),
    truncated: rows.length === RANGE_LIMIT,
  };
}

/** Pasa las filas a citas y les pone el color de la categoría de su servicio (una sola lectura de colores). */
async function withCategoryColors(organizationId: string, rows: Row[], timezone: string): Promise<BookingListItem[]> {
  const colors = await categoryColorMap(organizationId);
  return rows.map((r) => ({ ...toListItem(r, timezone), categoryColor: colorOfCategory(colors, r.serviceCategory) }));
}

function toListItem(r: Row, timezone: string): BookingListItem {
  const scheduledAtUtc = r.booking.scheduledAt.toISOString();
  const parts = partsInTz(scheduledAtUtc, timezone);
  return {
    id: r.booking.id,
    kind: r.booking.kind,
    status: r.booking.status,
    source: r.booking.source,
    scheduledAtUtc,
    durationMinutes: r.booking.durationMinutes,
    date: parts.date,
    time: parts.time,
    weekday: parts.weekday,
    contact: r.contactId ? { id: r.contactId, name: r.contactName ?? "" } : null,
    conversationId: r.booking.conversationId,
    connector: r.booking.connector,
    meetingLink: r.booking.meetingLink,
    linkPending: r.booking.linkPending,
    isTest: r.booking.isTest,
    notes: r.booking.notes,
    formAnswers: parseStoredAnswers(r.booking.formAnswers),
    changes: [],
    payment: null,
    holdExpiresAt: r.booking.holdExpiresAt ? r.booking.holdExpiresAt.toISOString() : null,
    busySource: r.booking.busySource ?? null,
    googleConflict:
      r.booking.googleConflictStart && r.booking.googleConflictEnd
        ? { startUtc: r.booking.googleConflictStart.toISOString(), endUtc: r.booking.googleConflictEnd.toISOString() }
        : null,
    confirmedAt: r.booking.confirmedAt ? r.booking.confirmedAt.toISOString() : null,
    categoryColor: null,
    calendarSync: r.booking.calendarSyncStatus
      ? {
          status: r.booking.calendarSyncStatus,
          error: r.booking.calendarSyncError,
          willRetry: r.booking.calendarSyncNextAt !== null,
          syncedAt: r.booking.calendarSyncedAt ? r.booking.calendarSyncedAt.toISOString() : null,
        }
      : null,
  };
}
