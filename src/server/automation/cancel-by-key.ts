import { and, eq, inArray, like, or } from "drizzle-orm";
import { loyaltyRedeemDedupeKey, loyaltyStampDedupeKey, saleCompletedDedupeKey } from "@/lib/automation";
import { schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import type { DbExecutor } from "@/server/loyalty/actions";

/**
 * Cancela las ejecuciones (y sus tareas pendientes) que nacieron de algo que YA NO EXISTE: una venta anulada, un sello
 * retirado. Va dentro de la transacción que deshace el hecho, así no hay una ventana en la que el mensaje siga vivo.
 *
 * Reglas:
 * - Solo toca ejecuciones `running`/`waiting` (lo ya enviado no se deshace) y tareas `pending`; una tarea en vuelo
 *   (`processing`) termina, pero su ejecución queda `cancelled` y el motor no encola el paso siguiente.
 * - Mismo orden de candados que `cancelPendingForBooking` (primero el `run`, luego la cola).
 * - El motivo queda en `automation_queue.error` (estado visible en el historial del flujo).
 * - Todo por `scoped()`: nunca cruza organizaciones.
 */

export type CancelByKeyOptions = {
  /** Llaves exactas (`dedupe_key`) de las ejecuciones a cancelar. */
  keys?: readonly string[];
  /** Prefijos de llave (`loyalty_reward:<tx>:` cubre un premio por hito). */
  keyPrefixes?: readonly string[];
  /** Si se da, solo las ejecuciones de ese contacto (p. ej. el cliente ANTERIOR de una venta editada). */
  contactId?: string;
};

export async function cancelRunsByDedupeKey(
  tx: DbExecutor,
  organizationId: string,
  reason: string,
  opts: CancelByKeyOptions
): Promise<number> {
  const r = schema.automationRun;
  const q = schema.automationQueue;
  const keys = opts.keys ?? [];
  const prefixes = opts.keyPrefixes ?? [];
  if (keys.length === 0 && prefixes.length === 0) return 0;

  // `_` y `%` son comodines de LIKE y los ids de este sistema pueden llevar `_`: se escapan para que el prefijo sea literal.
  const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
  const keyMatch = (col: typeof r.dedupeKey | typeof q.dedupeKey) =>
    or(
      keys.length > 0 ? inArray(col, [...keys]) : undefined,
      ...prefixes.map((p) => like(col, `${escapeLike(p)}%`))
    );

  const cancelled = await tx
    .update(r)
    .set({ status: "cancelled", waitingFor: null, endedAt: new Date() })
    .where(
      scoped(
        r.organizationId,
        organizationId,
        inArray(r.status, ["running", "waiting"]),
        keyMatch(r.dedupeKey),
        opts.contactId ? eq(r.contactId, opts.contactId) : undefined
      )
    )
    .returning({ id: r.id });

  const runIds = cancelled.map((x) => x.id);
  const pendingWhere = and(
    eq(q.status, "pending"),
    or(runIds.length > 0 ? inArray(q.runId, runIds) : undefined, keyMatch(q.dedupeKey)),
    opts.contactId ? eq(q.contactId, opts.contactId) : undefined
  );
  const tasks = await tx
    .update(q)
    .set({ status: "cancelled", lockedAt: null, error: reason })
    .where(scoped(q.organizationId, organizationId, pendingWhere))
    .returning({ id: q.id });
  return Math.max(cancelled.length, tasks.length);
}

/** Las llaves de las ejecuciones que un movimiento de sellos pudo originar: el sello y el premio de cada hito. */
export function loyaltyTransactionKeys(transactionId: string): { keys: string[]; keyPrefixes: string[] } {
  return { keys: [loyaltyStampDedupeKey(transactionId)], keyPrefixes: [`loyalty_reward:${transactionId}:`] };
}

/** La llave de lo que un canje pudo originar (`loyalty_reward_redeemed`). */
export function loyaltyRedeemKeys(transactionId: string): { keys: string[] } {
  return { keys: [loyaltyRedeemDedupeKey(transactionId)] };
}

/** Una venta anulada (o cuyo cliente cambió): cancela lo que nació de ella y quedaba pendiente. */
export async function cancelRunsForSale(
  tx: DbExecutor,
  organizationId: string,
  saleId: string,
  reason: string,
  opts: { contactId?: string } = {}
): Promise<number> {
  return cancelRunsByDedupeKey(tx, organizationId, reason, {
    keys: [saleCompletedDedupeKey(saleId)],
    ...(opts.contactId ? { contactId: opts.contactId } : {}),
  });
}
