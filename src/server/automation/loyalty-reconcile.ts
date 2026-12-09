import { and, gte, like, not, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { automationsEnabled } from "@/server/automation/flag";
import { onLoyaltyRewardRedeemed } from "@/server/automation/triggers";
import { dbTriggerStore, type TriggerStore } from "@/server/automation/trigger-store";
import { REDEMPTION_VOIDED_MARK, getLoyaltySettings } from "@/server/loyalty/actions";

/**
 * Reconciliación ligera de eventos de fidelización (sin tabla nueva: el libro `loyalty_transaction` ya es el registro durable).
 *
 * El aviso de un canje se emite DESPUÉS del commit; si el proceso muere justo entre el commit y la emisión, el evento se perdería.
 * Este barrido repasa los canjes de las últimas horas y los vuelve a emitir: es SEGURO repetir porque la llave del evento
 * (`loyalty_redeem:<movimiento>`) arranca una sola ejecución por flujo, y deja pasar solo lo que de verdad falta.
 *
 * Reglas: un canje anulado (marca `[anulado]`) no se emite; un flujo creado DESPUÉS del canje no reacciona a algo que ya había
 * pasado; la ventana es corta (un canje de hace días no se «resucita»). Solo canjes: reconstruir un sello o un desbloqueo exige
 * los sellos de la tarjeta en ese instante, que el libro no guarda (pendiente documentado).
 */

export const RECONCILE_WINDOW_MS = 3 * 60 * 60_000;
const MAX_PER_ORG = 200;

export type ReconcileRun = { organizations: number; checked: number; enqueued: number };

export async function reconcileRedemptions(
  now: Date = new Date(),
  store: TriggerStore = dbTriggerStore,
  enabled: () => boolean = automationsEnabled
): Promise<ReconcileRun> {
  const run: ReconcileRun = { organizations: 0, checked: 0, enqueued: 0 };
  if (!enabled()) return run;
  try {
    const since = new Date(now.getTime() - RECONCILE_WINDOW_MS);
    for (const organizationId of await store.listOrganizationIds()) {
      try {
        const flows = await store.activeFlows(organizationId, "loyalty_reward_redeemed");
        if (flows.length === 0) continue;
        run.organizations += 1;
        const tx = schema.loyaltyTransaction;
        const card = schema.customerLoyaltyCard;
        const rows = await getDb()
          .select({
            id: tx.id,
            stampsChange: tx.stampsChange,
            createdAt: tx.createdAt,
            contactId: card.contactId,
            currentStamps: card.currentStamps,
          })
          .from(tx)
          .innerJoin(card, and(sql`${card.id} = ${tx.cardId}`, sql`${card.organizationId} = ${tx.organizationId}`))
          .where(
            scoped(
              tx.organizationId,
              organizationId,
              sql`${tx.type} = 'redeemed'`,
              gte(tx.createdAt, since),
              not(like(sql`coalesce(${tx.notes}, '')`, `%${REDEMPTION_VOIDED_MARK.trim()}%`))
            )
          )
          .limit(MAX_PER_ORG);
        if (rows.length === 0) continue;
        const { milestones } = await getLoyaltySettings(organizationId);
        for (const r of rows) {
          run.checked += 1;
          // El hito se reconoce por lo que costó (el canje resta los sellos de su hito); si el programa ya no lo tiene, no hay de qué hablar.
          const milestone = milestones.find((m) => m.stamps === Math.abs(r.stampsChange));
          if (!milestone) continue;
          run.enqueued += await onLoyaltyRewardRedeemed(
            {
              organizationId,
              contactId: r.contactId,
              transactionId: r.id,
              currentStamps: r.currentStamps,
              redeemed: milestone,
              onlyFlowsCreatedAtOrBefore: r.createdAt,
            },
            store,
            enabled,
            () => now
          );
        }
      } catch (err) {
        console.error(`[automatizaciones] la reconciliación de canjes falló en ${organizationId}:`, err);
      }
    }
  } catch (err) {
    console.error("[automatizaciones] la reconciliación de canjes falló:", err);
  }
  return run;
}
