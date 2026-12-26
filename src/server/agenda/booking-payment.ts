import { and, eq, inArray, lte } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  PAYMENT_MODE_LABEL,
  moneyLabel,
  type PublicPayment,
  type TeamPayment,
} from "@/lib/booking-payment";
import { logBookingChange } from "@/server/agenda/booking-link";
import { eventBookingRules } from "@/server/agenda/event-types";
import { releaseExpiredHolds } from "@/server/agenda/payment-holds";
import { getSettings } from "@/server/agenda/settings";
import { BookingError, completeNewBooking, getContactName, lockAgenda, type BookingResult } from "@/server/agenda/service";
import { publish } from "@/server/events/bus";

/**
 * Enlaces de reserva (Paso 4) — el cobro de una reserva por enlace: confirmación, fallo, expiración y lectura.
 *
 * ÚNICA puerta que escribe `booking_payment` (la creación del cobro va dentro de la transacción de la reserva, en
 * `createSessionBooking`). Hoy el proveedor es `manual`: el negocio cobra por su cuenta (Yape, transferencia, enlace de
 * pago…) y confirma aquí; una pasarela futura llamaría a este mismo `confirmBookingPayment` desde su webhook. Todo por
 * `organizationId` / `scoped()` y bajo el candado de la agenda (la misma carrera que la reserva).
 */

type BookingRow = typeof schema.booking.$inferSelect;
type PaymentRow = typeof schema.bookingPayment.$inferSelect;

export type PaymentActor = "team" | "system";

/** El cobro de una cita (null si no tiene: la cita no cobraba). */
export async function getBookingPayment(organizationId: string, bookingId: string): Promise<PaymentRow | null> {
  const [row] = await getDb()
    .select()
    .from(schema.bookingPayment)
    .where(scoped(schema.bookingPayment.organizationId, organizationId, eq(schema.bookingPayment.bookingId, bookingId)))
    .limit(1);
  return row ?? null;
}

/** Lo que ve el cliente de su pago. */
export function toPublicPayment(
  row: PaymentRow,
  holdExpiresAt: Date | null,
  instructions: string | null
): PublicPayment {
  return {
    status: row.status,
    mode: row.mode,
    modeLabel: PAYMENT_MODE_LABEL[row.mode],
    amountCents: row.amountCents,
    currency: row.currency,
    amountLabel: moneyLabel(row.amountCents, row.currency),
    instructions,
    holdExpiresAt: row.status === "pending" && holdExpiresAt ? holdExpiresAt.toISOString() : null,
    reference: row.reference,
  };
}

/** Lo que ve el equipo: lo mismo más quién y cuándo lo confirmó. */
export function toTeamPayment(row: PaymentRow, holdExpiresAt: Date | null, instructions: string | null): TeamPayment {
  return {
    ...toPublicPayment(row, holdExpiresAt, instructions),
    id: row.id,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    confirmedBy: row.confirmedBy,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Los cobros de varias citas de UN negocio, por id de cita (para el listado y el panel). */
export async function paymentsByBooking(
  organizationId: string,
  bookingIds: string[],
  holds: Map<string, Date | null>
): Promise<Map<string, TeamPayment>> {
  const out = new Map<string, TeamPayment>();
  if (bookingIds.length === 0) return out;
  const rows = await getDb()
    .select()
    .from(schema.bookingPayment)
    .where(scoped(schema.bookingPayment.organizationId, organizationId, inArray(schema.bookingPayment.bookingId, bookingIds)));
  for (const r of rows) out.set(r.bookingId, toTeamPayment(r, holds.get(r.bookingId) ?? null, null));
  return out;
}

async function loadPair(
  tx: Pick<ReturnType<typeof getDb>, "select">,
  organizationId: string,
  bookingId: string
): Promise<{ booking: BookingRow; payment: PaymentRow } | null> {
  const [booking] = await tx
    .select()
    .from(schema.booking)
    .where(scoped(schema.booking.organizationId, organizationId, eq(schema.booking.id, bookingId)))
    .limit(1);
  if (!booking) return null;
  const [payment] = await tx
    .select()
    .from(schema.bookingPayment)
    .where(scoped(schema.bookingPayment.organizationId, organizationId, eq(schema.bookingPayment.bookingId, bookingId)))
    .limit(1);
  return payment ? { booking, payment } : null;
}

const isUniqueViolation = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
};

export type ConfirmResult = { changed: boolean; booking: BookingRow; result: BookingResult | null };

/**
 * El pago llegó: la reserva pasa de `pendiente_pago` a `agendada` y SOLO ENTONCES salen la reunión, Google Calendar, el
 * aviso al equipo y la confirmación + recordatorios del Paso 3 (con el enlace `/cita/<token>`). Idempotente: confirmar
 * dos veces no repite nada.
 *
 * Un pago que llega tarde: si la reserva aún no se había liberado (el barrido no pasó) se acepta; si ya se liberó por
 * vencimiento, se intenta recuperarla y, si el hueco ya lo tomó otra persona, responde `slot_taken` (el negocio decide
 * qué hacer con el dinero). Un pago rechazado, o de una reserva cancelada, no se reactiva.
 */
export async function confirmBookingPayment(input: {
  organizationId: string;
  bookingId: string;
  reference?: string | null;
  actor: PaymentActor;
  now?: Date;
}): Promise<ConfirmResult> {
  const now = input.now ?? new Date();
  const db = getDb();
  const outcome = await db.transaction(async (tx) => {
    await lockAgenda(tx, input.organizationId);
    const pair = await loadPair(tx, input.organizationId, input.bookingId);
    if (!pair || pair.booking.kind !== "session") throw new BookingError("not_found", "Esa reserva no existe.");
    const { booking, payment } = pair;
    if (payment.status === "paid") return { changed: false as const, booking, revived: false };
    const revivable = payment.status === "expired" && booking.status === "cancelada";
    if (!(payment.status === "pending" && booking.status === "pendiente_pago") && !revivable) {
      throw new BookingError("not_allowed", "Esta reserva ya no espera un pago (se canceló o el pago fue rechazado).");
    }
    if (revivable && booking.scheduledAt.getTime() <= now.getTime()) {
      throw new BookingError("not_allowed", "El plazo venció y el horario de la cita ya pasó.");
    }
    let next: BookingRow;
    try {
      const [row] = await tx
        .update(schema.booking)
        .set({ status: "agendada", holdExpiresAt: null, updatedAt: now })
        .where(scoped(schema.booking.organizationId, input.organizationId, eq(schema.booking.id, booking.id)))
        .returning();
      next = row!;
    } catch (err) {
      // El hueco lo tomó otra persona después de que venciera la retención.
      if (isUniqueViolation(err)) {
        throw new BookingError("slot_taken", "El plazo venció y ese horario ya lo ocupó otra reserva.");
      }
      throw err;
    }
    await tx
      .update(schema.bookingPayment)
      .set({ status: "paid", reference: input.reference ?? null, confirmedBy: input.actor, paidAt: now, updatedAt: now })
      .where(scoped(schema.bookingPayment.organizationId, input.organizationId, eq(schema.bookingPayment.id, payment.id)));
    return { changed: true as const, booking: next, revived: revivable };
  });
  if (!outcome.changed) return { changed: false, booking: outcome.booking, result: null };

  const booking = outcome.booking;
  // Efectos DESPUÉS de confirmar en la base: ninguno puede revertir el pago. El evento (si sigue existiendo) fija cómo
  // se entrega la reunión; sin él (se borró) se usa el conector del negocio.
  const [event] = booking.eventTypeId
    ? await getDb()
        .select()
        .from(schema.eventType)
        .where(scoped(schema.eventType.organizationId, input.organizationId, eq(schema.eventType.id, booking.eventTypeId)))
        .limit(1)
    : [];
  const settings = await getSettings(input.organizationId);
  const contactName = booking.contactId ? await getContactName(input.organizationId, booking.contactId) : "";
  if (outcome.revived && booking.eventTypeId) {
    await logBookingChange({ organizationId: input.organizationId, bookingId: booking.id, kind: "created", actor: input.actor, toAt: booking.scheduledAt });
  }
  const result = await completeNewBooking({
    booking,
    rules: event ? eventBookingRules(event) : undefined,
    settings,
    contactName,
    contactId: booking.contactId ?? "",
    isTest: booking.isTest,
    source: "booking_link",
    startUtc: booking.scheduledAt.toISOString(),
    logCreated: false,
  });
  return { changed: true, booking: result.booking, result };
}

/**
 * El pago no se pudo cobrar (el equipo lo marca): la reserva se cancela y el hueco queda libre al instante. Idempotente.
 * Solo aplica a una reserva que sigue esperando el pago.
 */
export async function failBookingPayment(input: {
  organizationId: string;
  bookingId: string;
  actor: PaymentActor;
  now?: Date;
}): Promise<{ changed: boolean }> {
  const now = input.now ?? new Date();
  const changed = await getDb().transaction(async (tx) => {
    await lockAgenda(tx, input.organizationId);
    const pair = await loadPair(tx, input.organizationId, input.bookingId);
    if (!pair) throw new BookingError("not_found", "Esa reserva no existe.");
    const { booking, payment } = pair;
    if (payment.status === "failed") return false;
    if (payment.status !== "pending" || booking.status !== "pendiente_pago") {
      throw new BookingError("not_allowed", "Esta reserva ya no espera un pago.");
    }
    await tx
      .update(schema.booking)
      .set({ status: "cancelada", holdExpiresAt: null, updatedAt: now })
      .where(scoped(schema.booking.organizationId, input.organizationId, eq(schema.booking.id, booking.id)));
    await tx
      .update(schema.bookingPayment)
      .set({ status: "failed", updatedAt: now })
      .where(scoped(schema.bookingPayment.organizationId, input.organizationId, eq(schema.bookingPayment.id, payment.id)));
    if (booking.eventTypeId) {
      await logBookingChange(
        { organizationId: input.organizationId, bookingId: booking.id, kind: "cancelled", actor: input.actor, fromAt: booking.scheduledAt },
        tx
      );
    }
    return true;
  });
  if (changed) publish(input.organizationId, { type: "booking.updated", data: { bookingId: input.bookingId } });
  return { changed };
}

/** Libera las retenciones vencidas de UN negocio (con su candado) y avisa a las pantallas. Devuelve los ids liberados. */
export async function releaseOrgHolds(organizationId: string, now: Date = new Date()): Promise<string[]> {
  const ids = await getDb().transaction(async (tx) => {
    await lockAgenda(tx, organizationId);
    return releaseExpiredHolds(tx, organizationId, now);
  });
  for (const bookingId of ids) publish(organizationId, { type: "booking.updated", data: { bookingId } });
  return ids;
}

/**
 * El barrido (cada minuto, junto al de Google Calendar): libera las retenciones vencidas de TODOS los negocios, una
 * transacción por negocio y con su candado. Nunca lanza. Devuelve cuántas reservas liberó.
 */
export async function sweepPaymentHolds(now: Date = new Date()): Promise<number> {
  let released = 0;
  try {
    const db = getDb();
    const due = await db
      .selectDistinct({ organizationId: schema.booking.organizationId })
      .from(schema.booking)
      .where(and(eq(schema.booking.status, "pendiente_pago"), lte(schema.booking.holdExpiresAt, now)))
      .limit(200);
    for (const { organizationId } of due) {
      try {
        released += (await releaseOrgHolds(organizationId, now)).length;
      } catch (err) {
        console.warn(`[pagos] no pude liberar las retenciones vencidas: ${err instanceof Error ? err.message : "error"}`);
      }
    }
  } catch (err) {
    console.warn(`[pagos] el barrido de retenciones falló: ${err instanceof Error ? err.message : "error"}`);
  }
  return released;
}
