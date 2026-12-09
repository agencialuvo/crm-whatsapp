import { and, desc, eq, gte, inArray, lt, lte, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import { getDb, schema } from "@/lib/db";
import type { LoyaltyMilestone } from "@/lib/db/schema";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import {
  MIN_ADJUST_NOTE,
  milestoneProgress,
  restrictedServices,
  saleEarnsStamp,
  sortMilestones,
  stampsAllowItems,
  type BirthdayCampaignDto,
  type BirthdayCampaignInput,
  type LoyaltySettingsInput,
} from "@/lib/loyalty";
import { parseRewardUnlocks, withoutUnlocked, withUnlocked } from "@/lib/loyalty-expiry";
import { normalizeMx } from "@/lib/meta/client";
import { todayInTz } from "@/lib/time/slots";
import { businessTimezone } from "@/server/analytics/period";
import { cancelRunsByDedupeKey, loyaltyRedeemKeys, loyaltyTransactionKeys } from "@/server/automation/cancel-by-key";
import { onLoyaltyRewardRedeemed, onLoyaltyRewardUnlocked, onLoyaltyStampEarned } from "@/server/automation/triggers";
import { SalonError } from "@/server/business/http";

/**
 * Módulo de Fidelización Virtual — tarjeta de sellos por cliente.
 *
 * Toda consulta pasa por `scoped()`. Las mutaciones de sellos son atómicas: una
 * sola transacción actualiza la tarjeta y deja la fila del historial, y cada
 * UPDATE lleva su condición en el WHERE (no lee-y-escribe), así que dos cajas
 * sellando a la vez no pierden un sello ni canjean dos veces el mismo premio.
 *
 * Las funciones aceptan la conexión o la transacción en curso (`DbExecutor`): así
 * el sello de una venta va en la MISMA transacción que el cobro.
 */

/** La conexión o la transacción en curso. */
export type DbExecutor = PgDatabase<PostgresJsQueryResultHKT, typeof schema>;

const settingsT = schema.loyaltySettings;
const cardT = schema.customerLoyaltyCard;
const txT = schema.loyaltyTransaction;

export type LoyaltySettings = typeof settingsT.$inferSelect;
export type CustomerLoyaltyCard = typeof cardT.$inferSelect;
export type LoyaltyTransaction = typeof txT.$inferSelect;
export type LoyaltyTransactionType = LoyaltyTransaction["type"];
export type { LoyaltyMilestone };

export interface RegisterLoyaltyTransactionParams {
  organizationId: string;
  contactId: string;
  type: LoyaltyTransactionType;
  staffId?: string | null;
  saleId?: string | null;
  notes?: string | null;
  /** Solo para `adjusted`: sellos a sumar (positivo) o quitar (negativo). Distinto de 0. */
  stampsChange?: number;
  /** Solo para `redeemed`: el hito a canjear. Sin él, el mejor premio alcanzado. */
  milestoneStamps?: number;
}

export interface RegisterLoyaltyTransactionResult {
  card: CustomerLoyaltyCard;
  transaction: LoyaltyTransaction;
  /** La tarjeta tiene al menos un premio canjeable. */
  rewardReady: boolean;
  /** Esta transacción cruzó algún hito (el momento de avisar al cliente). */
  rewardJustUnlocked: boolean;
  /** Los hitos que esta transacción acaba de desbloquear, de menor a mayor. */
  unlocked: LoyaltyMilestone[];
  /** El hito canjeado (solo en `redeemed`). */
  redeemed: LoyaltyMilestone | null;
  /** Sellos del premio final (cierra la tarjeta). */
  stampsRequired: number;
  /** Sellos que faltan para el siguiente hito (0 si ya alcanzó todos). */
  stampsRemaining: number;
  /** El siguiente hito tras esta transacción (null si ya alcanzó todos): lo usa el disparador de cada sello. */
  nextMilestone?: LoyaltyMilestone | null;
}

/* ------------------------------- configuración ------------------------------ */

/** Configuración del programa; si la organización no tiene, crea la de por defecto. */
export async function getLoyaltySettings(
  organizationId: string,
  db: DbExecutor = getDb()
): Promise<LoyaltySettings> {
  const find = () =>
    db.select().from(settingsT).where(scoped(settingsT.organizationId, organizationId)).limit(1);

  const [existing] = await find();
  if (existing) return existing;

  // `onConflictDoNothing`: dos peticiones simultáneas no chocan con el índice único.
  await db
    .insert(settingsT)
    .values({ id: newId("loyaltySettings"), organizationId })
    .onConflictDoNothing({ target: settingsT.organizationId });

  const [created] = await find();
  if (!created) throw new SalonError("loyalty_settings_unavailable", 404, "No se pudo leer la configuración de fidelización");
  return created;
}

/** Todos los servicios y ofertas de la lista son de esta organización (se guardan juntos: `srv_…` y `cmb_…`). */
async function assertServicesExist(db: DbExecutor, organizationId: string, ids: string[], message: string): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  const s = schema.service;
  const c = schema.combo;
  const [services, combos] = await Promise.all([
    db.select({ id: s.id }).from(s).where(scoped(s.organizationId, organizationId, inArray(s.id, unique))),
    db.select({ id: c.id }).from(c).where(scoped(c.organizationId, organizationId, inArray(c.id, unique))),
  ]);
  if (services.length + combos.length !== unique.length) throw new SalonError("service_not_found", 404, message);
}

/** La campaña de cumpleaños (Ajustes → Marketing); crea los ajustes por defecto si faltan. */
export async function getBirthdayCampaign(
  organizationId: string,
  db: DbExecutor = getDb()
): Promise<BirthdayCampaignDto> {
  const s = await getLoyaltySettings(organizationId, db);
  return { enabled: s.birthdayEnabled, percentage: s.birthdayPercentage, serviceIds: s.birthdayServiceIds };
}

export async function updateBirthdayCampaign(
  organizationId: string,
  input: BirthdayCampaignInput
): Promise<BirthdayCampaignDto> {
  const db = getDb();
  await getLoyaltySettings(organizationId, db); // garantiza la fila
  await assertServicesExist(db, organizationId, input.serviceIds, "Un servicio elegido ya no existe");
  const [row] = await db
    .update(settingsT)
    .set({
      birthdayEnabled: input.enabled,
      birthdayPercentage: input.percentage,
      birthdayServiceIds: input.serviceIds,
      updatedAt: new Date(),
    })
    .where(scoped(settingsT.organizationId, organizationId))
    .returning();
  if (!row) throw new SalonError("loyalty_settings_unavailable", 404, "No se pudo guardar la campaña");
  return { enabled: row.birthdayEnabled, percentage: row.birthdayPercentage, serviceIds: row.birthdayServiceIds };
}

/**
 * ¿Este cliente ya usó su descuento de cumpleaños en ese AÑO? Es un beneficio de una vez por año.
 * Cuenta una venta con el descuento aplicado y, para las anteriores a que existiera la marca en la venta,
 * la constancia «sin sello» que todavía cuelga de una venta que existe (una venta anulada se borra y deja
 * libre el beneficio).
 */
export async function birthdayUsedInYear(
  db: DbExecutor,
  organizationId: string,
  contactId: string,
  year: number
): Promise<boolean> {
  const from = new Date(Date.UTC(year, 0, 1));
  const to = new Date(Date.UTC(year + 1, 0, 1));
  const sale = schema.serviceSale;
  const [bySale] = await db
    .select({ id: sale.id })
    .from(sale)
    .where(
      scoped(
        sale.organizationId,
        organizationId,
        eq(sale.contactId, contactId),
        eq(sale.birthdayDiscount, true),
        gte(sale.createdAt, from),
        lt(sale.createdAt, to)
      )
    )
    .limit(1);
  if (bySale) return true;
  const [byTx] = await db
    .select({ id: txT.id })
    .from(txT)
    .innerJoin(cardT, eq(cardT.id, txT.cardId))
    .where(
      scoped(
        txT.organizationId,
        organizationId,
        eq(cardT.contactId, contactId),
        eq(txT.type, "birthday_excluded"),
        sql`${txT.saleId} is not null`,
        gte(txT.createdAt, from),
        lt(txT.createdAt, to)
      )
    )
    .limit(1);
  return !!byTx;
}

/** Marca que `reverseSaleRedemption` añade a las notas de un canje anulado: ese canje no cuenta como beneficio usado. */
export const REDEMPTION_VOIDED_MARK = " [anulado]";

export type BenefitKind = "loyalty_reward" | "birthday";

/**
 * ¿Aprovechó el cliente ese beneficio entre `from` (incluido) y `to` (excluido)?
 * - `loyalty_reward`: canjeó un premio de la tarjeta (un canje de una venta anulada no cuenta).
 * - `birthday`: una venta con el descuento de cumpleaños aplicado.
 * Los límites los pone quien llama (el mes o el año en la zona del negocio). Todo por `scoped()`.
 */
export async function benefitUsedBetween(
  db: DbExecutor,
  organizationId: string,
  contactId: string,
  benefit: BenefitKind,
  from: Date,
  to: Date
): Promise<boolean> {
  if (benefit === "birthday") {
    const sale = schema.serviceSale;
    const [row] = await db
      .select({ id: sale.id })
      .from(sale)
      .where(scoped(sale.organizationId, organizationId, eq(sale.contactId, contactId), eq(sale.birthdayDiscount, true), gte(sale.createdAt, from), lt(sale.createdAt, to)))
      .limit(1);
    return !!row;
  }
  const [row] = await db
    .select({ id: txT.id })
    .from(txT)
    .innerJoin(cardT, eq(cardT.id, txT.cardId))
    .where(
      scoped(
        txT.organizationId,
        organizationId,
        eq(cardT.contactId, contactId),
        eq(txT.type, "redeemed"),
        gte(txT.createdAt, from),
        lt(txT.createdAt, to),
        sql`coalesce(${txT.notes}, '') not like ${"%" + REDEMPTION_VOIDED_MARK.trim() + "%"}`
      )
    )
    .limit(1);
  return !!row;
}

/**
 * Canjear un premio DENTRO de una venta: el hito debe existir, la tarjeta alcanzarlo y, si el premio se
 * restringe a ciertos servicios u ofertas, la venta debe incluir al menos uno. Si algo no cuadra, la venta
 * entera falla (no se cobra sin canjear ni se canjea sin cobrar). Va en la transacción de la venta.
 */
export async function redeemInSale(
  tx: DbExecutor,
  p: {
    organizationId: string;
    contactId: string;
    saleId: string;
    staffId: string | null;
    milestoneStamps: number;
    items: { serviceId: string | null; comboId: string | null }[];
  }
): Promise<RegisterLoyaltyTransactionResult> {
  const settings = await getLoyaltySettings(p.organizationId, tx);
  if (!settings.enabled) {
    throw new SalonError("loyalty_disabled", 422, "La tarjeta de fidelización está apagada: no se puede canjear.");
  }
  const milestone = settings.milestones.find((m) => m.stamps === p.milestoneStamps);
  if (!milestone) throw new SalonError("milestone_not_found", 422, "Ese premio ya no está en el programa");
  const allowed = restrictedServices(milestone);
  if (allowed.length > 0 && !stampsAllowItems(allowed, p.items)) {
    const names = await namesOf(tx, p.organizationId, allowed);
    throw new SalonError(
      "reward_not_allowed",
      422,
      `Este premio solo se puede canjear en: ${names.join(", ") || "los servicios que elegiste"}.`
    );
  }
  return registerLoyaltyTransaction(
    {
      organizationId: p.organizationId,
      contactId: p.contactId,
      staffId: p.staffId,
      saleId: p.saleId,
      type: "redeemed",
      milestoneStamps: p.milestoneStamps,
      notes: `Canje en caja: ${milestone.title}`,
    },
    tx
  );
}

/** Los nombres de unos servicios u ofertas (para los mensajes). */
async function namesOf(db: DbExecutor, organizationId: string, ids: string[]): Promise<string[]> {
  const s = schema.service;
  const c = schema.combo;
  const [services, combos] = await Promise.all([
    db.select({ id: s.id, name: s.name }).from(s).where(scoped(s.organizationId, organizationId, inArray(s.id, ids))),
    db.select({ id: c.id, name: c.name }).from(c).where(scoped(c.organizationId, organizationId, inArray(c.id, ids))),
  ]);
  return [...services, ...combos].map((x) => x.name);
}

/**
 * Guarda la configuración del programa: los hitos (ordenados por sello; ya traen solo lo
 * suyo según su tipo), el icono de los sellos y el aspecto de la tarjeta. El icono y los
 * servicios referidos deben ser de esta organización.
 */
export async function updateLoyaltySettings(
  organizationId: string,
  input: LoyaltySettingsInput
): Promise<LoyaltySettings> {
  const db = getDb();
  await getLoyaltySettings(organizationId, db); // garantiza la fila

  const iconId = input.stampIconMediaId ?? null;
  if (iconId) {
    const m = schema.mediaLibraryItem;
    const [media] = await db
      .select({ id: m.id, kind: m.kind })
      .from(m)
      .where(scoped(m.organizationId, organizationId, eq(m.id, iconId)))
      .limit(1);
    if (!media) throw new SalonError("media_not_found", 404, "La imagen del sello no existe en tu biblioteca");
    if (media.kind !== "image") throw new SalonError("media_not_image", 422, "El icono del sello debe ser una imagen");
  }

  await assertServicesExist(
    db,
    organizationId,
    input.milestones.flatMap((m) => m.serviceIds ?? []),
    "Un servicio elegido ya no existe"
  );

  const [row] = await db
    .update(settingsT)
    .set({
      milestones: sortMilestones(input.milestones),
      stampIconMediaId: iconId,
      cardTitle: input.cardTitle,
      brandColor: input.brandColor.toLowerCase(),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.minStampAmountCents !== undefined ? { minStampAmountCents: input.minStampAmountCents } : {}),
      updatedAt: new Date(),
    })
    .where(scoped(settingsT.organizationId, organizationId))
    .returning();
  if (!row) throw new SalonError("loyalty_settings_unavailable", 404, "No se pudo guardar la configuración de fidelización");
  return row;
}

/* --------------------------------- tarjetas --------------------------------- */

async function assertContactInOrg(db: DbExecutor, organizationId: string, contactId: string): Promise<void> {
  const [row] = await db
    .select({ id: schema.contact.id })
    .from(schema.contact)
    .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, contactId)))
    .limit(1);
  if (!row) throw new SalonError("contact_not_found", 404, "Cliente no encontrado");
}

/** Tarjeta del cliente; si todavía no tiene, la crea en 0 sellos con su identificador de pase. */
export async function getOrCreateCustomerCard(
  organizationId: string,
  contactId: string,
  db: DbExecutor = getDb()
): Promise<CustomerLoyaltyCard> {
  const find = () =>
    db
      .select()
      .from(cardT)
      .where(scoped(cardT.organizationId, organizationId, eq(cardT.contactId, contactId)))
      .limit(1);

  const [existing] = await find();
  if (existing) return existing;

  await assertContactInOrg(db, organizationId, contactId);

  await db
    .insert(cardT)
    .values({
      id: newId("customerLoyaltyCard"),
      organizationId,
      contactId,
      currentStamps: 0,
      // Opaco y no adivinable: es el que viaja en el pase de Apple / Google Wallet.
      walletPassIdentifier: `vcr_${nanoid(24)}`,
    })
    .onConflictDoNothing({ target: [cardT.organizationId, cardT.contactId] });

  const [created] = await find();
  if (!created) throw new SalonError("loyalty_card_unavailable", 404, "No se pudo crear la tarjeta de fidelización");
  return created;
}

/* ------------------------------- transacciones ------------------------------ */

async function assertRefs(
  db: DbExecutor,
  organizationId: string,
  { staffId, saleId }: Pick<RegisterLoyaltyTransactionParams, "staffId" | "saleId">
): Promise<void> {
  if (staffId) {
    const [row] = await db
      .select({ id: schema.staff.id })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.id, staffId)))
      .limit(1);
    if (!row) throw new SalonError("staff_not_found", 404, "Miembro del equipo no encontrado");
  }
  if (saleId) {
    const [row] = await db
      .select({ id: schema.serviceSale.id })
      .from(schema.serviceSale)
      .where(scoped(schema.serviceSale.organizationId, organizationId, eq(schema.serviceSale.id, saleId)))
      .limit(1);
    if (!row) throw new SalonError("sale_not_found", 404, "Venta no encontrada");
  }
}

/**
 * Registra un movimiento de sellos y deja la tarjeta consistente, todo en una transacción.
 *
 * - `earned`: +1 sello. Si llega a `stampsRequired`, el resultado trae `rewardReady`.
 * - `redeemed`: resta `stampsRequired` sellos; falla (409) si la tarjeta no los tiene.
 * - `birthday_excluded`: solo deja constancia (0 sellos): el descuento de cumpleaños no acumula.
 * - `adjusted`: corrección manual con `stampsChange`; nunca deja la tarjeta bajo 0.
 */
export async function registerLoyaltyTransaction(
  params: RegisterLoyaltyTransactionParams,
  executor: DbExecutor = getDb()
): Promise<RegisterLoyaltyTransactionResult> {
  const { organizationId, contactId, type } = params;
  const staffId = params.staffId ?? null;
  const saleId = params.saleId ?? null;
  const notes = params.notes?.trim() ?? "";

  if (type === "adjusted") {
    const n = params.stampsChange;
    if (n === undefined || !Number.isInteger(n) || n === 0) {
      throw new SalonError("invalid_adjustment", 422, "El ajuste necesita un número entero de sellos distinto de 0");
    }
    if (notes.length < MIN_ADJUST_NOTE) {
      throw new SalonError("notes_required", 422, "El ajuste necesita un motivo (nota de auditoría)");
    }
  }

  const settings = await getLoyaltySettings(organizationId, executor);
  const card = await getOrCreateCustomerCard(organizationId, contactId, executor);
  await assertRefs(executor, organizationId, { staffId, saleId });

  const milestones = sortMilestones(settings.milestones);
  const finalStamps = milestones[milestones.length - 1]?.stamps ?? 0;

  // Canje: cada premio cuesta los sellos de su hito. Sin hito indicado, el mejor alcanzado.
  let redeemedMilestone: LoyaltyMilestone | null = null;
  if (type === "redeemed") {
    if (params.milestoneStamps !== undefined) {
      redeemedMilestone = milestones.find((m) => m.stamps === params.milestoneStamps) ?? null;
      if (!redeemedMilestone) {
        throw new SalonError("milestone_not_found", 422, "Ese premio ya no está en el programa");
      }
    } else {
      redeemedMilestone = milestoneProgress(milestones, card.currentStamps).best;
      if (!redeemedMilestone) {
        throw new SalonError("not_enough_stamps", 409, "La tarjeta todavía no alcanza ningún premio");
      }
    }
  }
  const cost = redeemedMilestone?.stamps ?? 0;
  const delta =
    type === "earned" ? 1 : type === "redeemed" ? -cost : type === "adjusted" ? params.stampsChange! : 0;

  // Dentro de una transacción ajena, `transaction()` abre un savepoint: si esto falla se
  // deshace solo lo del sello y quien llama decide si lo demás sigue.
  return executor.transaction(async (tx) => {
    const now = new Date();
    const mine = scoped(cardT.organizationId, organizationId, eq(cardT.id, card.id));
    let updated: CustomerLoyaltyCard | undefined;

    if (type === "earned") {
      [updated] = await tx
        .update(cardT)
        .set({
          currentStamps: sql`${cardT.currentStamps} + 1`,
          totalStampsEarned: sql`${cardT.totalStampsEarned} + 1`,
          lastStampedAt: now,
          updatedAt: now,
        })
        .where(mine)
        .returning();
    } else if (type === "redeemed") {
      // La condición va en el WHERE: si otra caja canjeó antes, no actualiza nada.
      [updated] = await tx
        .update(cardT)
        .set({
          currentStamps: sql`${cardT.currentStamps} - ${cost}`,
          totalRewardsRedeemed: sql`${cardT.totalRewardsRedeemed} + 1`,
          updatedAt: now,
        })
        .where(and(mine, gte(cardT.currentStamps, cost)))
        .returning();
      if (!updated) {
        throw new SalonError(
          "not_enough_stamps",
          409,
          `La tarjeta necesita ${cost} sellos para canjear «${redeemedMilestone?.title ?? "el premio"}»`
        );
      }
    } else if (type === "adjusted") {
      // `totalStampsEarned` es histórico de ganados: un ajuste hacia abajo no lo resta.
      [updated] = await tx
        .update(cardT)
        .set({
          currentStamps: sql`${cardT.currentStamps} + ${delta}`,
          totalStampsEarned: delta > 0 ? sql`${cardT.totalStampsEarned} + ${delta}` : cardT.totalStampsEarned,
          updatedAt: now,
        })
        // Ni bajo 0 ni por encima de la meta de la tarjeta (el último premio): más sellos no tienen sentido.
        .where(
          delta < 0
            ? and(mine, gte(cardT.currentStamps, -delta))
            : finalStamps > 0
              ? and(mine, lte(cardT.currentStamps, finalStamps - delta))
              : mine
        )
        .returning();
      if (!updated) {
        throw new SalonError(
          delta < 0 ? "not_enough_stamps" : "above_card_goal",
          409,
          delta < 0
            ? "El ajuste dejaría la tarjeta con sellos negativos"
            : `La tarjeta tiene un máximo de ${finalStamps} sellos: el ajuste lo superaría.`
        );
      }
    } else {
      // birthday_excluded: no altera sellos; se relee la tarjeta para devolver su estado actual.
      [updated] = await tx.select().from(cardT).where(mine).limit(1);
    }

    if (!updated) throw new SalonError("loyalty_card_unavailable", 404, "Tarjeta de fidelización no encontrada");

    const [transaction] = await tx
      .insert(txT)
      .values({
        id: newId("loyaltyTransaction"),
        organizationId,
        cardId: card.id,
        saleId,
        type,
        stampsChange: delta,
        notes: notes || (redeemedMilestone ? `Canje: ${redeemedMilestone.title}` : null),
        staffId,
      })
      .returning();
    if (!transaction) throw new SalonError("loyalty_tx_failed", 409, "No se pudo registrar el movimiento");

    let finalCard: CustomerLoyaltyCard = updated;
    const progress = milestoneProgress(milestones, updated.currentStamps);
    // Desbloqueado = hito cruzado hacia arriba por esta transacción (un canje solo resta).
    const before = updated.currentStamps - delta;
    const unlocked = delta > 0 ? milestones.filter((m) => m.stamps > before && m.stamps <= updated.currentStamps) : [];

    // Vigencia: al desbloquear se anota cuándo y hasta qué día vale (en la zona del negocio); al canjear se quita el registro.
    // El UPDATE de sellos de arriba ya tomó el candado de la fila, así que leer-y-escribir aquí no pierde nada.
    if (unlocked.length > 0 || redeemedMilestone) {
      let unlocks = parseRewardUnlocks(finalCard.rewardUnlocks);
      if (unlocked.length > 0) unlocks = withUnlocked(unlocks, unlocked, now, todayInTz(now, await businessTimezone(organizationId)));
      if (redeemedMilestone) unlocks = withoutUnlocked(unlocks, redeemedMilestone.stamps);
      const [withUnlocks] = await tx.update(cardT).set({ rewardUnlocks: unlocks }).where(mine).returning();
      if (withUnlocks) finalCard = withUnlocks;
    }
    return {
      card: finalCard,
      transaction,
      rewardReady: progress.best !== null,
      rewardJustUnlocked: unlocked.length > 0,
      unlocked,
      redeemed: redeemedMilestone,
      stampsRequired: finalStamps,
      stampsRemaining: progress.stampsRemaining,
      nextMilestone: progress.next,
    };
  });
}

/**
 * Avisa a las automatizaciones de los premios que un movimiento de sellos acaba de desbloquear
 * (`loyalty_reward_unlocked`). Se llama DESPUÉS del commit de la transacción que lo registró —nunca desde dentro de
 * ella—: ningún mensaje puede salir por un sello que luego se deshace. Nunca lanza.
 */
export async function announceLoyaltyUnlock(r: RegisterLoyaltyTransactionResult): Promise<void> {
  // Un canje avisa a los flujos `loyalty_reward_redeemed` (Caja y a mano pasan por aquí; la regularización no, a propósito).
  if (r.transaction.type === "redeemed" && r.redeemed) {
    try {
      await onLoyaltyRewardRedeemed({
        organizationId: r.card.organizationId,
        contactId: r.card.contactId,
        transactionId: r.transaction.id,
        currentStamps: r.card.currentStamps,
        redeemed: r.redeemed,
      });
    } catch (err) {
      console.error("[loyalty] no se pudo avisar a las automatizaciones del canje", err);
    }
    return;
  }
  // Cada sello ganado (`earned`) avisa a los flujos `loyalty_stamp_earned`, cruce o no un premio. Solo el sello de una venta:
  // un ajuste manual o un canje no «ganan» un sello, y la constancia de cumpleaños no suma. Va antes que el premio para que
  // «¡Un sello más!» salga antes que «¡Ganaste tu premio!» cuando el mismo sello cruza un hito.
  if (r.transaction.type === "earned" && r.transaction.stampsChange > 0) {
    try {
      await onLoyaltyStampEarned({
        organizationId: r.card.organizationId,
        contactId: r.card.contactId,
        transactionId: r.transaction.id,
        currentStamps: r.card.currentStamps,
        stampsAdded: r.transaction.stampsChange,
        nextMilestone: r.nextMilestone ?? null,
        stampsToNext: r.nextMilestone ? r.nextMilestone.stamps - r.card.currentStamps : null,
      });
    } catch (err) {
      console.error("[loyalty] no se pudo avisar a las automatizaciones del sello", err);
    }
  }
  if (r.unlocked.length === 0) return;
  try {
    await onLoyaltyRewardUnlocked({
      organizationId: r.card.organizationId,
      contactId: r.card.contactId,
      transactionId: r.transaction.id,
      currentStamps: r.card.currentStamps,
      unlocked: r.unlocked,
      expiresOnByStamps: Object.fromEntries(
        Object.entries(parseRewardUnlocks(r.card.rewardUnlocks)).map(([k, v]) => [Number(k), v.expiresOn])
      ),
    });
  } catch (err) {
    console.error("[loyalty] no se pudo avisar a las automatizaciones del premio", err);
  }
}

/* --------------------------------- consultas -------------------------------- */

export interface LoyaltyCardView {
  settings: LoyaltySettings;
  /** `null` si el cliente todavía no tiene tarjeta (no se crea al consultar). */
  card: CustomerLoyaltyCard | null;
  contact: { id: string; name: string; phone: string | null };
  /** Hay al menos un premio canjeable hoy. */
  rewardReady: boolean;
  /** Sellos que faltan para el siguiente hito (0 si ya alcanzó todos). */
  stampsRemaining: number;
  /** Premios alcanzados y canjeables hoy. */
  availableMilestones: LoyaltyMilestone[];
  nextMilestone: LoyaltyMilestone | null;
  /** Ruta pública del icono de los sellos (`null` = el palomito por defecto). */
  stampIconUrl: string | null;
  recent: LoyaltyTransaction[];
}

/** Cliente por `contactId` o por celular (mismo criterio que Caja: `waIdentity` o `phone`). */
export async function findLoyaltyContact(
  organizationId: string,
  by: { contactId?: string; phone?: string }
): Promise<{ id: string; name: string; phone: string | null }> {
  const db = getDb();
  const c = schema.contact;
  const phone = by.phone ? normalizeMx(by.phone) : null;
  const cond = by.contactId
    ? eq(c.id, by.contactId)
    : phone
      ? and(eq(c.channel, "whatsapp"), or(eq(c.waIdentity, phone), eq(c.phone, phone)))
      : undefined;
  if (!cond) throw new SalonError("contact_required", 422, "Indica el cliente (contactId o celular)");
  const [row] = await db
    .select({ id: c.id, name: c.name, phone: c.phone })
    .from(c)
    .where(scoped(c.organizationId, organizationId, cond))
    .limit(1);
  if (!row) throw new SalonError("contact_not_found", 404, "Cliente no encontrado");
  return row;
}

/** La tarjeta de un cliente con su avance y últimos movimientos. Solo lee: no crea la tarjeta. */
export async function getLoyaltyCardView(
  organizationId: string,
  by: { contactId?: string; phone?: string }
): Promise<LoyaltyCardView> {
  const db = getDb();
  const contact = await findLoyaltyContact(organizationId, by);
  const settings = await getLoyaltySettings(organizationId);
  const [card] = await db
    .select()
    .from(cardT)
    .where(scoped(cardT.organizationId, organizationId, eq(cardT.contactId, contact.id)))
    .limit(1);
  const recent = card
    ? await db
        .select()
        .from(txT)
        .where(scoped(txT.organizationId, organizationId, eq(txT.cardId, card.id)))
        .orderBy(desc(txT.createdAt))
        .limit(20)
    : [];
  const progress = milestoneProgress(sortMilestones(settings.milestones), card?.currentStamps ?? 0);
  return {
    settings,
    card: card ?? null,
    contact,
    rewardReady: progress.best !== null,
    stampsRemaining: progress.stampsRemaining,
    availableMilestones: progress.reached,
    nextMilestone: progress.next,
    stampIconUrl: settings.stampIconMediaId ? `/api/medios/${settings.stampIconMediaId}/archivo` : null,
    recent,
  };
}

/* ------------------------------ caja (venta) -------------------------------- */

/**
 * Sello de una venta de Caja, dentro de la transacción de la venta.
 *
 * - Con descuento de cumpleaños: `birthday_excluded` (no suma sellos).
 * - Si no: `earned` (+1).
 *
 * La fidelización NUNCA bloquea un cobro: si falla (el savepoint deshace solo el sello),
 * la venta sigue y se devuelve `null`.
 */
export async function stampSale(
  tx: DbExecutor,
  p: {
    organizationId: string;
    contactId: string;
    saleId: string;
    staffId: string | null;
    birthdayDiscount: boolean;
    /** Lo cobrado: decide si la venta da sello (monto mínimo de la tarjeta, sin importar el servicio). */
    amountCents: number;
  }
): Promise<RegisterLoyaltyTransactionResult | null> {
  try {
    const settings = await getLoyaltySettings(p.organizationId, tx);
    // Programa apagado, o la venta no llega al monto mínimo: no hay tarjeta que tocar.
    if (!settings.enabled || !saleEarnsStamp(settings.minStampAmountCents, p.amountCents)) return null;
    return await registerLoyaltyTransaction(
      {
        organizationId: p.organizationId,
        contactId: p.contactId,
        staffId: p.staffId,
        saleId: p.saleId,
        type: p.birthdayDiscount ? "birthday_excluded" : "earned",
        notes: p.birthdayDiscount
          ? "Descuento de cumpleaños: no acumula sellos"
          : "Sello por venta en caja",
      },
      tx
    );
  } catch (err) {
    console.error("[loyalty] no se pudo sellar la venta", p.saleId, err);
    return null;
  }
}

/**
 * Tras EDITAR una venta, deja el sello como corresponde al monto y al cliente nuevos: si ya no llega al monto
 * mínimo (o cambió el cliente) se retira el sello; si ahora llega y no lo tenía, se otorga. Una venta con
 * descuento de cumpleaños o con canje de premio no suma sello. Va en la transacción de la edición.
 * Devuelve cómo quedó para que la pantalla pueda decirlo.
 */
export async function syncSaleStamp(
  tx: DbExecutor,
  p: {
    organizationId: string;
    saleId: string;
    contactId: string | null;
    previousContactId: string | null;
    staffId: string | null;
    amountCents: number;
    birthdayDiscount: boolean;
    /** Recibe el sello que acaba de otorgarse: quien llama avisa de un premio desbloqueado cuando la transacción termine. */
    onStamped?: (r: RegisterLoyaltyTransactionResult) => void;
  }
): Promise<{ had: boolean; has: boolean }> {
  const [earned] = await tx
    .select({ id: txT.id })
    .from(txT)
    .where(scoped(txT.organizationId, p.organizationId, eq(txT.saleId, p.saleId), eq(txT.type, "earned")))
    .limit(1);
  const [redeemed] = await tx
    .select({ id: txT.id })
    .from(txT)
    .where(scoped(txT.organizationId, p.organizationId, eq(txT.saleId, p.saleId), eq(txT.type, "redeemed")))
    .limit(1);
  const settings = await getLoyaltySettings(p.organizationId, tx);
  const had = !!earned;
  const wants =
    !!p.contactId &&
    !p.birthdayDiscount &&
    !redeemed &&
    settings.enabled &&
    saleEarnsStamp(settings.minStampAmountCents, p.amountCents);
  const contactChanged = p.contactId !== p.previousContactId;
  if (had && (!wants || contactChanged)) await reverseSaleStamp(tx, p.organizationId, p.saleId);
  const keeps = had && wants && !contactChanged;
  if (wants && !keeps && p.contactId) {
    const stamped = await stampSale(tx, {
      organizationId: p.organizationId,
      contactId: p.contactId,
      saleId: p.saleId,
      staffId: p.staffId,
      birthdayDiscount: false,
      amountCents: p.amountCents,
    });
    if (stamped) p.onStamped?.(stamped);
    return { had, has: stamped !== null };
  }
  return { had, has: keeps };
}

/**
 * Anular una venta que canjeó un premio devuelve los sellos del canje (y descuenta el premio entregado),
 * dejando constancia. Va dentro de la transacción de la anulación, antes de borrar la venta.
 */
export async function reverseSaleRedemption(
  tx: DbExecutor,
  organizationId: string,
  saleId: string
): Promise<void> {
  const [redeemed] = await tx
    .select({ id: txT.id, cardId: txT.cardId, stampsChange: txT.stampsChange })
    .from(txT)
    .where(scoped(txT.organizationId, organizationId, eq(txT.saleId, saleId), eq(txT.type, "redeemed")))
    .limit(1);
  if (!redeemed) return;
  // El mensaje de «canjeaste tu premio» que quedaba por salir ya no tiene de qué hablar: se cancela en la misma transacción.
  await cancelRunsByDedupeKey(tx, organizationId, "sale_redemption_reversed", loyaltyRedeemKeys(redeemed.id));
  const back = Math.abs(redeemed.stampsChange);
  await tx
    .update(cardT)
    .set({
      currentStamps: sql`${cardT.currentStamps} + ${back}`,
      totalRewardsRedeemed: sql`GREATEST(${cardT.totalRewardsRedeemed} - 1, 0)`,
      updatedAt: new Date(),
    })
    .where(scoped(cardT.organizationId, organizationId, eq(cardT.id, redeemed.cardId)));
  await tx.insert(txT).values({
    id: newId("loyaltyTransaction"),
    organizationId,
    cardId: redeemed.cardId,
    saleId: null,
    type: "adjusted",
    stampsChange: back,
    notes: "Venta anulada: se devuelven los sellos del canje",
  });
  // El canje original se conserva en el historial, pero ya no cuenta como «beneficio usado» (ver `benefitUsedBetween`).
  await tx
    .update(txT)
    .set({ notes: sql`coalesce(${txT.notes}, '') || ${REDEMPTION_VOIDED_MARK}` })
    .where(scoped(txT.organizationId, organizationId, eq(txT.saleId, saleId), eq(txT.type, "redeemed")));
}

/**
 * Anular una venta deshace su sello (como todo efecto derivado): se resta el sello que
 * ganó, sin bajar de 0, y queda un `adjusted` en el historial. Va dentro de la
 * transacción de la anulación.
 */
export async function reverseSaleStamp(
  tx: DbExecutor,
  organizationId: string,
  saleId: string
): Promise<void> {
  const [earned] = await tx
    .select({ id: txT.id, cardId: txT.cardId })
    .from(txT)
    .where(scoped(txT.organizationId, organizationId, eq(txT.saleId, saleId), eq(txT.type, "earned")))
    .limit(1);
  if (!earned) return;
  // El mensaje del sello (o del premio) que quedaba por salir ya no tiene de qué hablar: se cancela en la misma transacción.
  await cancelRunsByDedupeKey(tx, organizationId, "sale_stamp_reversed", loyaltyTransactionKeys(earned.id));
  // Ese sello ya no es de esta venta: se desvincula para no revertirlo dos veces ni darlo por vigente.
  await tx
    .update(txT)
    .set({ saleId: null })
    .where(scoped(txT.organizationId, organizationId, eq(txT.saleId, saleId), eq(txT.type, "earned")));
  await tx
    .update(cardT)
    .set({
      currentStamps: sql`GREATEST(${cardT.currentStamps} - 1, 0)`,
      totalStampsEarned: sql`GREATEST(${cardT.totalStampsEarned} - 1, 0)`,
      updatedAt: new Date(),
    })
    .where(scoped(cardT.organizationId, organizationId, eq(cardT.id, earned.cardId)));
  await tx.insert(txT).values({
    id: newId("loyaltyTransaction"),
    organizationId,
    cardId: earned.cardId,
    saleId: null, // la venta se borra; el historial conserva la nota
    type: "adjusted",
    stampsChange: -1,
    notes: "Venta anulada: se retira su sello",
  });
}
