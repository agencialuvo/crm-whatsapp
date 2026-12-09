import { sql } from "drizzle-orm";
import { loyaltyExpiringDedupeKey, loyaltyFlowMatches, parseTriggerConfig } from "@/lib/automation";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import type { LoyaltyMilestone } from "@/lib/db/schema";
import { EXPIRY_REMINDER_DEFAULT_DAYS, expiringRewards, parseRewardUnlocks, type RewardUnlocks } from "@/lib/loyalty-expiry";
import { todayInTz } from "@/lib/time/slots";
import { emitAutomationEvent } from "@/server/automation/events";
import { automationsEnabled } from "@/server/automation/flag";
import { dbTriggerStore, type TriggerStore } from "@/server/automation/trigger-store";
import { getLoyaltySettings } from "@/server/loyalty/actions";

/**
 * Automatizaciones — «Premio por vencer» (`loyalty_reward_expiring`): un barrido (cada 30 min con el resto de los disparadores)
 * que avisa a quien tiene un premio con vigencia cerca de vencer.
 *
 * - La vigencia vive en `customer_loyalty_card.reward_unlocks` (día del negocio, ver `loyalty-expiry.ts`); aquí no se calcula
 *   nada de fechas: se usa `expiringRewards` con el «hoy» de la zona del negocio.
 * - Es una VENTANA (vence dentro de `daysBefore` días o menos) y no «justo N días antes»: un día sin barrido no pierde el aviso.
 *   Idempotente: la llave `loyalty_expiring:<sellos>:<vence>` arranca UNA ejecución por premio y vencimiento, aunque el barrido
 *   corra mil veces. Un premio que se vuelve a ganar tiene otro vencimiento y avisa otra vez.
 * - Nunca avisa de un premio canjeado (canjear borra su registro) ni del mismo día en que se ganó.
 * - Anti-bucle: es solo lectura de la tarjeta + un evento; no escribe nada que otro disparador escuche.
 * - Todo por `scoped()`; una organización que falla no frena a las demás.
 */

export type ExpiryCard = { contactId: string; rewardUnlocks: RewardUnlocks };

export type ExpiryDeps = {
  /** Tarjetas de la organización con algún premio con registro de vigencia. */
  cardsWithUnlocks(organizationId: string): Promise<ExpiryCard[]>;
  /** El programa de fidelidad: sus hitos (para el título del premio) y si está encendido. */
  program(organizationId: string): Promise<{ enabled: boolean; milestones: readonly LoyaltyMilestone[] }>;
};

/** Tope de tarjetas por organización y pasada (el resto entra en la siguiente: la ventana no se pierde). */
const MAX_CARDS_PER_PASS = 5000;

export const dbExpiryDeps: ExpiryDeps = {
  async cardsWithUnlocks(organizationId) {
    const c = schema.customerLoyaltyCard;
    const rows = await getDb()
      .select({ contactId: c.contactId, rewardUnlocks: c.rewardUnlocks })
      .from(c)
      .where(scoped(c.organizationId, organizationId, sql`${c.rewardUnlocks} <> '{}'::jsonb`))
      .limit(MAX_CARDS_PER_PASS);
    return rows.map((r) => ({ contactId: r.contactId, rewardUnlocks: parseRewardUnlocks(r.rewardUnlocks) }));
  },
  async program(organizationId) {
    const s = await getLoyaltySettings(organizationId);
    return { enabled: s.enabled, milestones: s.milestones };
  },
};

export type ExpiryRun = { organizations: number; flows: number; due: number; enqueued: number };

/** Una pasada del aviso de vencimiento. Nunca lanza. */
export async function runExpiryReminders(
  now: Date = new Date(),
  store: TriggerStore = dbTriggerStore,
  deps: ExpiryDeps = dbExpiryDeps,
  enabled: () => boolean = automationsEnabled
): Promise<ExpiryRun> {
  const run: ExpiryRun = { organizations: 0, flows: 0, due: 0, enqueued: 0 };
  if (!enabled()) return run;
  try {
    for (const organizationId of await store.listOrganizationIds()) {
      try {
        const flows = await store.activeFlows(organizationId, "loyalty_reward_expiring");
        if (flows.length === 0) continue;
        run.organizations += 1;
        const program = await deps.program(organizationId);
        if (!program.enabled) continue;
        const timezone = await store.timezone(organizationId);
        const today = todayInTz(now, timezone);
        const cards = await deps.cardsWithUnlocks(organizationId);
        if (cards.length === 0) continue;
        const unlockedDayOf = (iso: string) => todayInTz(new Date(iso), timezone);

        for (const flow of flows) {
          run.flows += 1;
          const config = parseTriggerConfig(flow.triggerConfig);
          const daysBefore = config.daysBefore ?? EXPIRY_REMINDER_DEFAULT_DAYS;
          for (const card of cards) {
            for (const due of expiringRewards(card.rewardUnlocks, today, daysBefore, unlockedDayOf)) {
              if (!loyaltyFlowMatches(config, due.stamps)) continue;
              // Un hito que el programa ya no tiene no tiene de qué hablar.
              const milestone = program.milestones.find((m) => m.stamps === due.stamps);
              if (!milestone) continue;
              run.due += 1;
              run.enqueued += await emitAutomationEvent(
                {
                  organizationId,
                  trigger: "loyalty_reward_expiring",
                  contactId: card.contactId,
                  dedupeKey: loyaltyExpiringDedupeKey(due.stamps, due.expiresOn),
                  context: {
                    loyalty: {
                      milestoneStamps: milestone.stamps,
                      title: milestone.title,
                      rewardType: milestone.rewardType,
                      ...(milestone.discountPercentage !== undefined ? { discountPercentage: milestone.discountPercentage } : {}),
                      expiresOn: due.expiresOn,
                    },
                  },
                  // Solo ESTE flujo: cada uno tiene su propia ventana (`daysBefore`).
                  matches: (f) => f.id === flow.id,
                },
                store,
                () => now
              );
            }
          }
        }
      } catch (err) {
        console.error(`[automatizaciones] el aviso de vencimiento falló en ${organizationId}:`, err);
      }
    }
  } catch (err) {
    console.error("[automatizaciones] el barrido de vencimientos falló:", err);
  }
  return run;
}
