import { and, asc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { REGULARIZE_DEFAULT_LIMIT, REGULARIZE_MAX_LIMIT, type RegularizeResultDto } from "@/lib/loyalty";
import { dayIsoInTz } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { SalonError } from "@/server/business/http";
import { getLoyaltySettings, registerLoyaltyTransaction } from "@/server/loyalty/actions";
import { eligibleSalesWhere } from "@/server/loyalty/preview";

/**
 * Fidelización — REGULARIZACIÓN EXPLÍCITA de ventas anteriores que hoy cumplirían las reglas y no tienen sello.
 *
 * Solo la dispara una persona (dueño o administrador) tras ver la vista previa y confirmar. Reglas:
 *   · La misma condición que la vista previa (`eligibleSalesWhere`): se regulariza exactamente lo que se contó.
 *   · Orden cronológico (más antigua primero, luego por id): cada cliente recibe sus sellos en el orden en que compró.
 *   · Tope por ejecución (`limit`); lo que sobre queda para otra pasada (`hasMore`).
 *   · Una transacción POR venta, con la fila de la venta bloqueada `FOR UPDATE` (el mismo candado que usa `updateSale`):
 *     no puede chocar con una edición ni con otra regularización, y dentro se REVALIDA todo con la venta ya bloqueada.
 *     Si la venta cambió o ya tiene sello, se salta (idempotente: repetir la acción no duplica nada).
 *   · Reutiliza `registerLoyaltyTransaction` (`earned`), así la tarjeta y el historial quedan como con un cobro normal;
 *     la nota deja «Regularización retroactiva», la fecha de la venta y quién lo pidió.
 *   · NO dispara automatizaciones: ni «sello ganado» ni «premio desbloqueado» (no se llama a `announceLoyaltyUnlock`).
 *     Un cliente puede quedar con un premio disponible sin aviso: así no salen mensajes por compras antiguas.
 * Un fallo en una venta se cuenta y la pasada sigue con las demás.
 */

export async function regularizeUnstampedSales(
  organizationId: string,
  input: { actorUserId: string; from?: string | null; to?: string | null; limit?: number; expectedSales: number }
): Promise<RegularizeResultDto> {
  const db = getDb();
  const settings = await getLoyaltySettings(organizationId);
  if (!settings.enabled) {
    throw new SalonError("loyalty_disabled", 409, "El programa de fidelización está apagado: no hay sellos que regularizar.");
  }
  const timezone = await businessTimezone(organizationId);
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? REGULARIZE_DEFAULT_LIMIT), 1), REGULARIZE_MAX_LIMIT);
  const s = schema.serviceSale;
  const b = schema.booking;
  const where = eligibleSalesWhere(organizationId, {
    minAmountCents: settings.minStampAmountCents,
    timezone,
    from: input.from,
    to: input.to,
  });

  // Confirmación: lo que la persona vio en la vista previa debe seguir siendo cierto (si no, que vuelva a revisar).
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(s)
    .leftJoin(b, eq(b.id, s.bookingId))
    .where(where);
  if (n !== input.expectedSales) {
    throw new SalonError(
      "preview_changed",
      409,
      `Las ventas por regularizar cambiaron (ahora son ${n}, viste ${input.expectedSales}). Revisa la vista previa de nuevo.`
    );
  }

  const [actor] = await db
    .select({ name: schema.user.name })
    .from(schema.user)
    .where(eq(schema.user.id, input.actorUserId))
    .limit(1);
  const actorLabel = actor?.name?.trim() || "el equipo";

  // `limit + 1` para saber si queda más sin una segunda consulta.
  const candidates = await db
    .select({ id: s.id, contactId: s.contactId, createdAt: s.createdAt })
    .from(s)
    .leftJoin(b, eq(b.id, s.bookingId))
    .where(where)
    .orderBy(asc(s.createdAt), asc(s.id))
    .limit(limit + 1);
  const batch = candidates.slice(0, limit);

  const result: RegularizeResultDto = {
    requested: batch.length,
    stamped: 0,
    skipped: 0,
    failed: 0,
    hasMore: candidates.length > limit,
    remaining: Math.max(n - batch.length, 0),
  };

  for (const c of batch) {
    try {
      const done = await db.transaction(async (tx) => {
        // La venta, bloqueada: nadie la edita ni la regulariza a la vez, y se relee lo que valía al llegar aquí.
        const [sale] = await tx
          .select({
            contactId: s.contactId,
            staffId: s.staffId,
            amountCents: s.amountCents,
            birthdayDiscount: s.birthdayDiscount,
            createdAt: s.createdAt,
          })
          .from(s)
          .where(scoped(s.organizationId, organizationId, eq(s.id, c.id)))
          .limit(1)
          .for("update");
        if (!sale || !sale.contactId || sale.birthdayDiscount || sale.amountCents < settings.minStampAmountCents) return false;

        // Revalida con la venta bloqueada: sin sello ni canje ligados a ella.
        const [existing] = await tx
          .select({ id: schema.loyaltyTransaction.id })
          .from(schema.loyaltyTransaction)
          .where(
            and(
              eq(schema.loyaltyTransaction.organizationId, organizationId),
              eq(schema.loyaltyTransaction.saleId, c.id),
              sql`${schema.loyaltyTransaction.type} in ('earned', 'redeemed')`
            )
          )
          .limit(1);
        if (existing) return false;

        const day = dayIsoInTz(sale.createdAt, timezone).split("-").reverse().join("/");
        await registerLoyaltyTransaction(
          {
            organizationId,
            contactId: sale.contactId,
            staffId: sale.staffId,
            saleId: c.id,
            type: "earned",
            notes: `Regularización retroactiva: sello de la venta del ${day}, pedida por ${actorLabel}`,
          },
          tx
        );
        return true;
      });
      if (done) result.stamped += 1;
      else result.skipped += 1;
    } catch (err) {
      result.failed += 1;
      console.error("[loyalty] no se pudo regularizar la venta", c.id, err);
    }
  }
  result.remaining = Math.max(n - result.stamped, 0);
  return result;
}
