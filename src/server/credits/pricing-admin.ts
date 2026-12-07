import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { DEFAULT_PLAN_QUOTA_UNITS, DEFAULT_RATES, EDITABLE_RATE_KEYS, PRICING_LIMITS, UNLIMITED, quotaForPlan, type RateUnitKind } from "@/lib/credits";
import { creditsEnabled } from "./flag";
import { clearRateCache } from "./pricing";

/**
 * Monedas — la gestión de TARIFAS y de la CUOTA MENSUAL de cada plan, lo que el Super Admin cambia. Son datos de la
 * plataforma (no de una organización), así que, como el catálogo de paquetes, cada cambio deja su rastro en la
 * auditoría del panel DENTRO de la misma transacción: no existe un cambio sin su registro ni un registro sin cambio.
 *
 * - Tarifas: nunca se edita una fila; cambiar un precio AGREGA una versión con su `effective_from` (el historial queda
 *   y un cobro ya hecho no se toca). Solo se versiona el precio: el servicio, la categoría y la unidad de cada clave
 *   salen de `DEFAULT_RATES` y no se aceptan del llamador.
 * - Cuota: `plan.features.monthlyCoins`. Se aplica a partir del PRÓXIMO periodo de cada organización (la cuota ya
 *   concedida de un periodo en curso no se reescribe; un cambio de plan sí ajusta hacia arriba, ver `credits-sync`).
 */

export type PricingActor = { userId: string; email?: string | null; ip?: string | null };

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

async function writeAudit(
  tx: Tx,
  actor: PricingActor,
  action: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
  reason: string | null
): Promise<void> {
  // La única puerta de estas dos acciones; el rastro viaja en la misma transacción que el cambio.
  await tx.insert(schema.superAdminAudit).values({
    id: newId("superAdminAudit"),
    actorUserId: actor.userId,
    actorEmail: actor.email ?? null,
    action,
    before,
    after,
    reason,
    ip: actor.ip ?? null,
  });
}

/* ───────────────────────── Tarifas ───────────────────────── */

export type RateVersionView = {
  id: string;
  key: string;
  service: string;
  category: string | null;
  unitKind: RateUnitKind;
  /** Unidades por consumo (100 = 1 moneda). */
  amount: number;
  effectiveFrom: Date;
  createdAt: Date;
  createdByEmail: string | null;
  note: string | null;
  /** `current`: la que cobra ahora · `scheduled`: empieza más adelante · `past`: ya reemplazada. */
  status: "current" | "scheduled" | "past";
};

/** Todas las versiones de las tarifas, agrupables por clave: primero las claves en el orden del catálogo, y en cada una la más reciente arriba. */
export async function listRateHistory(now: Date = new Date()): Promise<RateVersionView[]> {
  const rows = await getDb()
    .select({
      id: schema.creditRate.id,
      key: schema.creditRate.key,
      service: schema.creditRate.service,
      category: schema.creditRate.category,
      unitKind: schema.creditRate.unitKind,
      amount: schema.creditRate.amount,
      effectiveFrom: schema.creditRate.effectiveFrom,
      createdAt: schema.creditRate.createdAt,
      note: schema.creditRate.note,
      createdByEmail: schema.user.email,
    })
    .from(schema.creditRate)
    .leftJoin(schema.user, eq(schema.user.id, schema.creditRate.createdByUserId))
    .orderBy(asc(schema.creditRate.key), desc(schema.creditRate.effectiveFrom));

  const currentIdByKey = new Map<string, string>();
  for (const r of rows) if (r.effectiveFrom.getTime() <= now.getTime() && !currentIdByKey.has(r.key)) currentIdByKey.set(r.key, r.id);

  const order = (key: string) => {
    const i = EDITABLE_RATE_KEYS.indexOf(key);
    return i === -1 ? EDITABLE_RATE_KEYS.length : i;
  };
  return rows
    .map((r): RateVersionView => ({
      ...r,
      unitKind: r.unitKind as RateUnitKind,
      status: r.effectiveFrom.getTime() > now.getTime() ? "scheduled" : currentIdByKey.get(r.key) === r.id ? "current" : "past",
    }))
    .sort((a, b) => order(a.key) - order(b.key) || b.effectiveFrom.getTime() - a.effectiveFrom.getTime());
}

export type RateSetInput = {
  key: string;
  /** Unidades por consumo, entero ≥ 0 (0 = solo medido). */
  amount: number;
  /** Cuándo empieza a regir. Por defecto ahora; no puede ser pasado ni a más de un año. */
  effectiveFrom?: Date;
  note: string;
};

export type RateSetResult =
  | { status: "applied"; rate: RateVersionView }
  | { status: "duplicate" }
  | { status: "unknown_key" }
  | { status: "invalid"; reason: "amount" | "date" | "note" }
  | { status: "disabled" };

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Agrega una versión de la tarifa `key` y deja el rastro en la auditoría. Nunca edita ni borra una versión existente. */
export async function setRateVersion(actor: PricingActor, input: RateSetInput, now: Date = new Date()): Promise<RateSetResult> {
  if (!creditsEnabled()) return { status: "disabled" };
  const base = DEFAULT_RATES.find((r) => r.key === input.key);
  if (!base || !EDITABLE_RATE_KEYS.includes(input.key)) return { status: "unknown_key" };
  if (!Number.isInteger(input.amount) || input.amount < 0 || input.amount > PRICING_LIMITS.maxRateUnits) return { status: "invalid", reason: "amount" };
  const note = input.note.trim();
  if (note.length < 3 || note.length > 300) return { status: "invalid", reason: "note" };
  const from = input.effectiveFrom ?? now;
  if (Number.isNaN(from.getTime()) || from.getTime() < now.getTime() - MINUTE || from.getTime() > now.getTime() + PRICING_LIMITS.maxDaysAhead * DAY) {
    return { status: "invalid", reason: "date" };
  }

  const result = await getDb().transaction(async (tx): Promise<RateSetResult & { before?: RateVersionView | null }> => {
    // Serializa los cambios de UNA clave: «la vigente de antes» que se audita es la que de verdad se reemplaza.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`credit_rate:${input.key}`}))`);
    const [current] = await tx
      .select()
      .from(schema.creditRate)
      .where(and(eq(schema.creditRate.key, input.key), lte(schema.creditRate.effectiveFrom, now)))
      .orderBy(desc(schema.creditRate.effectiveFrom))
      .limit(1);

    const [row] = await tx
      .insert(schema.creditRate)
      .values({
        id: newId("creditRate"),
        key: base.key,
        service: base.service,
        category: base.category,
        unitKind: base.unitKind,
        amount: input.amount,
        effectiveFrom: from,
        createdByUserId: actor.userId || null,
        note,
      })
      .onConflictDoNothing({ target: [schema.creditRate.key, schema.creditRate.effectiveFrom] })
      .returning();
    if (!row) return { status: "duplicate" };

    await writeAudit(
      tx,
      actor,
      "credit_rate.set",
      current ? { key: current.key, amountUnits: current.amount, effectiveFrom: current.effectiveFrom.toISOString() } : null,
      { key: row.key, amountUnits: row.amount, effectiveFrom: row.effectiveFrom.toISOString() },
      note
    );
    return {
      status: "applied",
      rate: {
        id: row.id,
        key: row.key,
        service: row.service,
        category: row.category,
        unitKind: row.unitKind as RateUnitKind,
        amount: row.amount,
        effectiveFrom: row.effectiveFrom,
        createdAt: row.createdAt,
        createdByEmail: actor.email ?? null,
        note: row.note,
        status: row.effectiveFrom.getTime() > now.getTime() ? "scheduled" : "current",
      },
    };
  });
  // La caché de 30 s de este proceso se vacía: el nuevo precio rige ya aquí; los demás procesos lo ven en ≤ 30 s.
  if (result.status === "applied") clearRateCache();
  return result;
}

/* ───────────────────────── Cuota mensual por plan ───────────────────────── */

export type PlanQuotaView = {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  priceMonthlyCents: number;
  currency: string;
  /** Lo guardado en el plan (`monthlyCoins`), o `null` si el plan no lo declara. */
  explicit: number | null;
  /** Lo que rige de verdad: lo explícito, o el valor provisional del `slug`, o 0. `UNLIMITED` (-1) = sin tope. */
  effective: number;
  /** De dónde sale lo que rige. */
  source: "plan" | "default" | "none";
};

/** Todos los planes (también los inactivos: una organización puede seguir en uno) con su cuota. */
export async function listPlanQuotas(): Promise<PlanQuotaView[]> {
  const rows = await getDb().select().from(schema.plan).orderBy(asc(schema.plan.sortOrder), asc(schema.plan.priceMonthlyCents), asc(schema.plan.id));
  return rows.map((p) => {
    const raw = p.features?.monthlyCoins;
    const explicit = typeof raw === "number" ? raw : null;
    const effective = quotaForPlan({ slug: p.slug, features: p.features });
    const explicitValid = explicit !== null && Number.isInteger(explicit) && (explicit >= 0 || explicit === UNLIMITED);
    const source: PlanQuotaView["source"] = explicitValid ? "plan" : p.slug in DEFAULT_PLAN_QUOTA_UNITS ? "default" : "none";
    return {
      id: p.id,
      name: p.name,
      slug: p.slug,
      active: p.active,
      priceMonthlyCents: p.priceMonthlyCents,
      currency: p.currency,
      explicit,
      effective,
      source,
    };
  });
}

export type PlanQuotaResult =
  | { status: "updated"; plan: PlanQuotaView }
  | { status: "nothing"; plan: PlanQuotaView }
  | { status: "not_found" }
  | { status: "invalid" };

/** Fija la cuota mensual de un plan, en UNIDADES (`UNLIMITED` = -1: sin tope). Con rastro en la auditoría. */
export async function setPlanQuota(actor: PricingActor, planId: string, units: number, reason: string | null = null): Promise<PlanQuotaResult> {
  const valid = Number.isInteger(units) && (units === UNLIMITED || (units >= 0 && units <= PRICING_LIMITS.maxQuotaUnits));
  if (!valid) return { status: "invalid" };

  const outcome = await getDb().transaction(async (tx): Promise<{ status: "updated" | "nothing" | "not_found"; before?: number | null; slug?: string }> => {
    const [before] = await tx.select().from(schema.plan).where(eq(schema.plan.id, planId)).limit(1).for("update");
    if (!before) return { status: "not_found" };
    const prev = typeof before.features?.monthlyCoins === "number" ? before.features.monthlyCoins : null;
    if (prev === units) return { status: "nothing", before: prev, slug: before.slug };
    await tx
      .update(schema.plan)
      .set({ features: sql`${schema.plan.features} || jsonb_build_object('monthlyCoins', ${units}::int)` })
      .where(eq(schema.plan.id, planId));
    await writeAudit(
      tx,
      actor,
      "credit_plan_quota.set",
      { planId, slug: before.slug, monthlyCoins: prev },
      { planId, slug: before.slug, monthlyCoins: units },
      reason
    );
    return { status: "updated", before: prev, slug: before.slug };
  });

  if (outcome.status === "not_found") return { status: "not_found" };
  const plan = (await listPlanQuotas()).find((p) => p.id === planId);
  if (!plan) return { status: "not_found" };
  return { status: outcome.status, plan };
}
