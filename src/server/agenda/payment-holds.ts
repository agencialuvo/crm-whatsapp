import { and, eq, inArray, lte } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { logBookingChange } from "@/server/agenda/booking-link";

/**
 * Enlaces de reserva (Paso 4) — la liberación de los huecos que se retuvieron para un pago que no llegó.
 *
 * Una reserva `pendiente_pago` ocupa su hueco hasta `hold_expires_at`. Mientras el barrido no corre, la disponibilidad ya
 * la ignora (ver `availability.ts`); pero el índice único todavía la cuenta, así que quien reserva el mismo hueco la
 * libera ANTES (`releaseExpiredHolds`, bajo el candado de la agenda). Módulo sin dependencias del motor para que
 * `service.ts` pueda usarlo sin ciclos.
 */

type Tx = Pick<ReturnType<typeof getDb>, "update" | "insert">;

/**
 * Cancela las retenciones vencidas de UN negocio (la cita pasa a `cancelada`, su cobro a `expired`, y queda en el
 * historial como cambio del sistema). Devuelve los ids liberados. Idempotente: una segunda llamada no encuentra nada.
 * Hay que llamarla con el candado de la agenda tomado (la usan la reserva y el barrido).
 */
export async function releaseExpiredHolds(tx: Tx, organizationId: string, now: Date): Promise<string[]> {
  const released = await tx
    .update(schema.booking)
    .set({ status: "cancelada", holdExpiresAt: null, updatedAt: now })
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        and(eq(schema.booking.status, "pendiente_pago"), lte(schema.booking.holdExpiresAt, now))
      )
    )
    .returning({ id: schema.booking.id, scheduledAt: schema.booking.scheduledAt, eventTypeId: schema.booking.eventTypeId });
  if (released.length === 0) return [];
  const ids = released.map((r) => r.id);
  await tx
    .update(schema.bookingPayment)
    .set({ status: "expired", updatedAt: now })
    .where(
      scoped(
        schema.bookingPayment.organizationId,
        organizationId,
        and(inArray(schema.bookingPayment.bookingId, ids), eq(schema.bookingPayment.status, "pending"))
      )
    );
  for (const r of released) {
    if (r.eventTypeId) {
      await logBookingChange({ organizationId, bookingId: r.id, kind: "cancelled", actor: "system", fromAt: r.scheduledAt }, tx);
    }
  }
  return ids;
}
