import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { publicBusinessName } from "@/lib/branding";
import { parseOrgMetadata } from "@/server/business-profile";
import {
  selfServiceDecision,
  type ManagedBookingView,
  type SelfServiceAction,
  type SelfServiceDecision,
} from "@/lib/booking-manage";
import { MODALITY_LABEL } from "@/lib/event-types";
import { dayIsoInTz, dayLabelInTz, format12h } from "@/lib/time/slots";
import { clientRescheduleCount, signManageToken, verifyManageToken } from "@/server/agenda/booking-link";
import { getBookingPayment, releaseOrgHolds, toPublicPayment } from "@/server/agenda/booking-payment";
import { eventAvailability, eventBookingRules, type PublicDay } from "@/server/agenda/event-types";
import { getSettings } from "@/server/agenda/settings";
import { BookingError, cancelBooking, rescheduleBooking } from "@/server/agenda/service";
import { notify } from "@/server/notifications/service";

/**
 * Enlaces de reserva (Paso 3) — la autogestión del cliente: ver su cita, cancelarla o moverla con las reglas de SU tipo
 * de evento. La puerta es el enlace opaco (`verifyManageToken`): sin una firma válida no se sabe nada, ni siquiera si la cita
 * existe. Una vez resuelta la cita, todo lo demás va por `organizationId` de ESA cita (`scoped()`), y las operaciones
 * reutilizan el motor (`rescheduleBooking` / `cancelBooking`): mismo candado, mismo índice único, mismos respiros.
 */

type BookingRow = typeof schema.booking.$inferSelect;
type EventRow = typeof schema.eventType.$inferSelect;

export class ManageError extends Error {
  constructor(
    public code: "not_found" | "not_allowed",
    message: string
  ) {
    super(message);
    this.name = "ManageError";
  }
}

export type ManageCtx = {
  booking: BookingRow;
  event: EventRow;
  organizationId: string;
  organizationName: string;
  orgSlug: string | null;
  timezone: string;
};

/** Resuelve el enlace a la cita. `null` = no existe, la firma no vale o no es una cita de un tipo de evento. */
export async function resolveManagedBooking(token: string): Promise<ManageCtx | null> {
  const bookingId = verifyManageToken(token);
  if (!bookingId) return null;
  const db = getDb();
  // La firma del enlace ES la autorización: con ella se lee la cita por su llave primaria; todo lo siguiente va acotado
  // a la organización de esa cita.
  let [booking] = await db.select().from(schema.booking).where(eq(schema.booking.id, bookingId)).limit(1);
  // Paso 4: si la retención de pago ya venció, se libera ahora (sin esperar al barrido) y se lee el estado real.
  if (booking?.status === "pendiente_pago" && booking.holdExpiresAt && booking.holdExpiresAt.getTime() <= Date.now()) {
    await releaseOrgHolds(booking.organizationId).catch(() => undefined);
    [booking] = await db.select().from(schema.booking).where(eq(schema.booking.id, bookingId)).limit(1);
  }
  if (!booking || booking.kind !== "session" || !booking.eventTypeId || booking.source !== "booking_link") return null;
  const [event] = await db
    .select()
    .from(schema.eventType)
    .where(scoped(schema.eventType.organizationId, booking.organizationId, eq(schema.eventType.id, booking.eventTypeId)))
    .limit(1);
  if (!event) return null;
  const [org] = await db
    .select({ name: schema.organization.name, slug: schema.organization.slug, metadata: schema.organization.metadata })
    .from(schema.organization)
    .where(eq(schema.organization.id, booking.organizationId))
    .limit(1);
  if (!org) return null;
  const settings = await getSettings(booking.organizationId);
  return {
    booking,
    event,
    organizationId: booking.organizationId,
    organizationName: publicBusinessName(org.name, (parseOrgMetadata(org.metadata).branding as Parameters<typeof publicBusinessName>[1]) ?? null),
    orgSlug: org.slug,
    timezone: settings.timezone,
  };
}

async function decisionFor(ctx: ManageCtx, now: Date): Promise<SelfServiceDecision> {
  return selfServiceDecision({
    status: ctx.booking.status,
    scheduledAt: ctx.booking.scheduledAt,
    now,
    rules: {
      allowCancel: ctx.event.allowClientCancel,
      allowReschedule: ctx.event.allowClientReschedule,
      cutoffMinutes: ctx.event.selfServiceCutoffMinutes,
    },
    clientReschedules: await clientRescheduleCount(ctx.organizationId, ctx.booking.id),
  });
}

const messageOf = (a: SelfServiceAction): string | null => (a.ok ? null : a.message);

/** Lo que ve el cliente de su cita (y qué puede hacer con ella ahora). */
export async function viewOf(ctx: ManageCtx, now: Date = new Date()): Promise<ManagedBookingView> {
  const { booking, event, timezone } = ctx;
  const decision = await decisionFor(ctx, now);
  let staffName: string | null = null;
  if (booking.staffId) {
    const [st] = await getDb()
      .select({ name: schema.staff.name })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, ctx.organizationId, eq(schema.staff.id, booking.staffId)))
      .limit(1);
    staffName = st?.name ?? null;
  }
  const startUtc = booking.scheduledAt.toISOString();
  return {
    organizationName: ctx.organizationName,
    eventName: event.name,
    eventSlug: event.slug,
    orgSlug: ctx.orgSlug,
    status: booking.status as ManagedBookingView["status"],
    startUtc,
    label: dayLabelInTz(startUtc, timezone, now),
    time: format12h(startUtc, timezone),
    durationMinutes: booking.durationMinutes,
    modality: event.modality,
    modalityLabel: MODALITY_LABEL[event.modality],
    locationText: event.modality === "in_person" ? event.locationText : null,
    callPhone: event.modality === "call_whatsapp" ? event.callPhone : null,
    meetingLink: booking.meetingLink,
    staffName,
    timezone,
    answers: (booking.formAnswers ?? []).map((a) => ({ label: a.label, display: a.display })),
    deadline: decision.deadline.toISOString(),
    deadlineLabel: `${dayLabelInTz(decision.deadline.toISOString(), timezone, now)}, ${format12h(decision.deadline, timezone)}`,
    canCancel: decision.cancel.ok,
    canReschedule: decision.reschedule.ok,
    cancelMessage: messageOf(decision.cancel),
    rescheduleMessage: messageOf(decision.reschedule),
    payment: await paymentViewOf(ctx),
  };
}

/** El cobro de la cita tal como lo ve el cliente (con cómo pagar mientras siga pendiente). */
async function paymentViewOf(ctx: ManageCtx): Promise<ManagedBookingView["payment"]> {
  const payment = await getBookingPayment(ctx.organizationId, ctx.booking.id);
  if (!payment) return null;
  return toPublicPayment(payment, ctx.booking.holdExpiresAt, payment.status === "pending" ? ctx.event.paymentInstructions : null);
}

const teamLink = (ctx: ManageCtx, at: Date) =>
  `/citas?pestana=sillas&fecha=${dayIsoInTz(at, ctx.timezone)}&cita=${ctx.booking.id}`;

/** Cancela la cita (si el tipo de evento lo permite y está a tiempo). Libera el horario en el motor y en el calendario. */
export async function cancelByClient(ctx: ManageCtx, now: Date = new Date()): Promise<ManagedBookingView> {
  const decision = await decisionFor(ctx, now);
  if (!decision.cancel.ok) throw new ManageError("not_allowed", decision.cancel.message);
  try {
    await cancelBooking({ organizationId: ctx.organizationId, bookingId: ctx.booking.id, actor: "client" });
  } catch (err) {
    if (err instanceof BookingError) throw new ManageError("not_allowed", err.message);
    throw err;
  }
  if (!ctx.booking.isTest) {
    await notify(ctx.organizationId, {
      title: "Cita cancelada por el cliente",
      message: `${ctx.event.name} · ${dayLabelInTz(ctx.booking.scheduledAt.toISOString(), ctx.timezone, now)}, ${format12h(ctx.booking.scheduledAt, ctx.timezone)}`,
      category: "cita",
      link: teamLink(ctx, ctx.booking.scheduledAt),
    }).catch((err) => console.warn(`[reservas] no pude avisar la cancelación: ${err instanceof Error ? err.message : "error"}`));
  }
  const fresh = await resolveManagedBooking(signManageToken(ctx.booking.id));
  return viewOf(fresh ?? { ...ctx, booking: { ...ctx.booking, status: "cancelada" } }, now);
}

/** Los huecos reales para mover la cita (mismo evento: duración, respiros, bloqueos, tope diario y reglas vigentes). */
export async function rescheduleOptions(
  ctx: ManageCtx,
  range: { fromISO?: string; toISO?: string },
  now: Date = new Date()
): Promise<{ timezone: string; today: string; lastDay: string; days: PublicDay[] }> {
  const decision = await decisionFor(ctx, now);
  if (!decision.reschedule.ok) throw new ManageError("not_allowed", decision.reschedule.message);
  return eventAvailability({ row: ctx.event, organizationId: ctx.organizationId, timezone: ctx.timezone }, range, now, { excludeBookingId: ctx.booking.id });
}

/** Mueve la cita a otro hueco. `BookingError` (`slot_taken`, `day_full`, `invalid`) si ya no se puede. */
export async function rescheduleByClient(ctx: ManageCtx, startUtc: string, now: Date = new Date()): Promise<ManagedBookingView> {
  const decision = await decisionFor(ctx, now);
  if (!decision.reschedule.ok) throw new ManageError("not_allowed", decision.reschedule.message);
  const before = ctx.booking.scheduledAt;
  await rescheduleBooking({
    organizationId: ctx.organizationId,
    bookingId: ctx.booking.id,
    startUtc,
    eventRules: eventBookingRules(ctx.event),
    actor: "client",
    now,
  });
  if (!ctx.booking.isTest) {
    await notify(ctx.organizationId, {
      title: "Cita reprogramada por el cliente",
      message: `${ctx.event.name} · de ${dayLabelInTz(before.toISOString(), ctx.timezone, now)}, ${format12h(before, ctx.timezone)} a ${dayLabelInTz(startUtc, ctx.timezone, now)}, ${format12h(startUtc, ctx.timezone)}`,
      category: "cita",
      link: teamLink(ctx, new Date(startUtc)),
    }).catch((err) => console.warn(`[reservas] no pude avisar la reprogramación: ${err instanceof Error ? err.message : "error"}`));
  }
  const fresh = await resolveManagedBooking(signManageToken(ctx.booking.id));
  return viewOf(fresh ?? ctx, now);
}
