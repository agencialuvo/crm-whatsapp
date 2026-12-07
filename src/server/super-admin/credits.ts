import { RATE_LABELS, UNLIMITED, coinsToUnits, pricePerCoinCents } from "@/lib/credits";
import type { CreditsActionInput, PackCreateInput, PackDto, PackUpdateInput, PlanQuotaDto, PlanQuotaInput, RateSetInput, RateVersionDto } from "@/lib/super-admin-credits";
import {
  createPack,
  listPacks,
  updatePack,
  type PackRow,
  adjustCredits,
  calibrationReport,
  configureCut,
  creditsEnabled,
  listPlanQuotas,
  listRateHistory,
  setPlanQuota,
  setRateVersion,
  type PlanQuotaView,
  type RateVersionView,
  orgCreditDetail,
  type CalibrationReport,
  type OrgCreditDetail,
} from "@/server/credits";
import { refundPurchase } from "@/server/billing/credit-topup";
import { lastReconcile, runReconcile, type ReconcileState } from "@/server/saas/credits-sync";

/**
 * Monedas — lo que el panel de Super Admin ve y hace. Es el ÚNICO camino de la API de Super Admin hacia la puerta de
 * monedas: las rutas no la importan directo. Todo lo que cambia saldo o corte pasa por las operaciones de la puerta
 * (idempotentes y con su registro en el libro: quién, cuánto y por qué).
 */

const DAY = 24 * 60 * 60 * 1000;

export type CreditsOverview = { report: CalibrationReport; reconcile: ReconcileState | null };

/** El reporte de calibración de los últimos `days` días y el último resultado de la conciliación. */
export async function creditsOverview(days: number, now: Date = new Date()): Promise<CreditsOverview> {
  const report = await calibrationReport({ from: new Date(now.getTime() - days * DAY), to: new Date(now.getTime() + 1000) });
  return { report, reconcile: lastReconcile() };
}

export async function creditsOrgDetail(organizationId: string, days = 30, now: Date = new Date()): Promise<OrgCreditDetail | null> {
  return orgCreditDetail(organizationId, { from: new Date(now.getTime() - days * DAY), to: new Date(now.getTime() + 1000) });
}

export type ActionOutcome =
  | { ok: true; duplicate: boolean }
  | { ok: false; status: 404 | 409 | 422; code: string; message: string };

const OFF: ActionOutcome = { ok: false, status: 409, code: "credits_off", message: "Las monedas están apagadas en esta instancia (CREDITS)." };

/** Aplica un ajuste manual o cambia el corte de UNA organización. */
export async function applyCreditsAction(
  admin: { userId: string },
  organizationId: string,
  input: CreditsActionInput
): Promise<ActionOutcome> {
  if (!creditsEnabled()) return OFF;
  const exists = await orgCreditDetail(organizationId, { from: new Date(), to: new Date() });
  if (!exists) return { ok: false, status: 404, code: "not_found", message: "Organización no encontrada" };

  if (input.action === "adjust") {
    const res = await adjustCredits({
      organizationId,
      bucket: input.bucket,
      amount: coinsToUnits(input.coins),
      idempotencyKey: `op:${input.requestId}`,
      actorUserId: admin.userId,
      note: input.note,
    });
    if (res.status === "rejected") {
      return { ok: false, status: 422, code: res.reason ?? "rejected", message: "La cuota del plan no puede quedar en negativo." };
    }
    if (res.status === "disabled") return OFF;
    console.info(`[monedas] ajuste de ${admin.userId} en ${organizationId}: ${input.bucket} ${input.coins} (${res.status})`);
    return { ok: true, duplicate: res.status === "duplicate" };
  }

  const res = await configureCut({
    organizationId,
    cutEnabled: input.cutEnabled,
    ...(input.overdraftCoins !== undefined ? { overdraftLimit: coinsToUnits(input.overdraftCoins) } : {}),
  });
  if (res.status === "disabled") return OFF;
  console.info(`[monedas] corte de ${organizationId} ${input.cutEnabled ? "ACTIVADO" : "desactivado"} por ${admin.userId}`);
  return { ok: true, duplicate: false };
}

/* ───────────────────── Catálogo de paquetes de recarga ───────────────────── */

const toPackDto = (p: PackRow): PackDto => ({
  id: p.id,
  name: p.name,
  units: p.units,
  priceCents: p.priceCents,
  currency: p.currency,
  active: p.active,
  sortOrder: p.sortOrder,
  pricePerCoinCents: Math.round(pricePerCoinCents(p) * 100) / 100,
  createdAt: p.createdAt.toISOString(),
});

/** Todo el catálogo (activos e inactivos), en el orden en que se muestra. */
export async function packsOverview(): Promise<PackDto[]> {
  return (await listPacks()).map(toPackDto);
}

export type PackOutcome = { ok: true; pack: PackDto; changed: boolean } | { ok: false; status: 404 | 409 | 422; code: string; message: string };
type Actor = { userId: string; email?: string; ip?: string | null };

const NAME_TAKEN: PackOutcome = { ok: false, status: 409, code: "name_taken", message: "Ya existe un paquete con ese nombre." };

export async function packCreate(actor: Actor, input: PackCreateInput): Promise<PackOutcome> {
  const res = await createPack({
    name: input.name,
    units: coinsToUnits(input.coins),
    priceCents: input.priceCents,
    currency: input.currency,
    sortOrder: input.sortOrder,
    active: input.active,
  }, actor);
  if (res.status === "name_taken") return NAME_TAKEN;
  if (res.status === "limit_reached") return { ok: false, status: 409, code: "limit_reached", message: "Se alcanzó el máximo de paquetes; desactiva o reutiliza uno." };
  if (res.status !== "created") return { ok: false, status: 422, code: "invalid", message: "No se pudo crear el paquete." };
  return { ok: true, pack: toPackDto(res.pack), changed: true };
}

export async function packUpdate(actor: Actor, id: string, input: PackUpdateInput): Promise<PackOutcome> {
  const { coins, ...rest } = input;
  const res = await updatePack(id, { ...rest, ...(coins !== undefined ? { units: coinsToUnits(coins) } : {}) }, actor);
  if (res.status === "not_found") return { ok: false, status: 404, code: "not_found", message: "Paquete no encontrado" };
  if (res.status === "name_taken") return NAME_TAKEN;
  if (res.status === "nothing") return { ok: true, pack: toPackDto(res.pack), changed: false };
  if (res.status !== "updated") return { ok: false, status: 422, code: "invalid", message: "No se pudo actualizar el paquete." };
  return { ok: true, pack: toPackDto(res.pack), changed: true };
}

/** Concilia ahora, a pedido del operador. `null` con las monedas apagadas. */
export async function reconcileNow(repair: boolean): Promise<ReconcileState | null> {
  return runReconcile({ repair });
}

/** Reembolsa una recarga (primero en Culqi, luego se descuentan las monedas). Idempotente. */
export async function topupRefund(
  actorUserId: string,
  topupId: string,
  reason?: string
): Promise<{ ok: true; duplicate: boolean } | { ok: false; status: 404 | 409 | 422 | 429 | 502 | 503; code: string; message: string }> {
  return refundPurchase({ topupId, actorUserId, reason });
}

/* ───────────────────── Tarifas y cuota mensual por plan ───────────────────── */

const toRateDto = (r: RateVersionView): RateVersionDto => ({
  id: r.id,
  key: r.key,
  label: RATE_LABELS[r.key] ?? r.key,
  unitKind: r.unitKind,
  amount: r.amount,
  effectiveFrom: r.effectiveFrom.toISOString(),
  createdAt: r.createdAt.toISOString(),
  createdByEmail: r.createdByEmail,
  note: r.note,
  status: r.status,
});

/** El historial de todas las tarifas (vigente, programadas y anteriores). */
export async function ratesOverview(): Promise<RateVersionDto[]> {
  return (await listRateHistory()).map(toRateDto);
}

export type RateOutcome = { ok: true; rate: RateVersionDto } | { ok: false; status: 404 | 409 | 422; code: string; message: string };

/** Agrega una versión de una tarifa (nunca edita una existente) con su rastro en la auditoría. */
export async function rateSet(actor: Actor, input: RateSetInput): Promise<RateOutcome> {
  const res = await setRateVersion(actor, {
    key: input.key,
    amount: coinsToUnits(input.coins),
    ...(input.effectiveFrom ? { effectiveFrom: new Date(input.effectiveFrom) } : {}),
    note: input.note,
  });
  switch (res.status) {
    case "applied":
      return { ok: true, rate: toRateDto(res.rate) };
    case "disabled":
      return { ok: false, status: 409, code: "credits_off", message: OFF.ok ? "" : OFF.message };
    case "unknown_key":
      return { ok: false, status: 404, code: "unknown_rate", message: "Esa tarifa no existe." };
    case "duplicate":
      return { ok: false, status: 409, code: "duplicate", message: "Ya hay una versión de esa tarifa que empieza en ese mismo instante." };
    case "invalid":
      return {
        ok: false,
        status: 422,
        code: `invalid_${res.reason}`,
        message: res.reason === "date" ? "La fecha de inicio no puede ser pasada ni estar a más de un año." : res.reason === "amount" ? "El monto no es válido." : "Escribe el motivo (3 a 300 caracteres).",
      };
  }
}

const toPlanDto = (p: PlanQuotaView): PlanQuotaDto => ({ ...p });

/** Los planes con su cuota mensual (la guardada y la que rige). */
export async function planQuotasOverview(): Promise<PlanQuotaDto[]> {
  return (await listPlanQuotas()).map(toPlanDto);
}

export type PlanQuotaOutcome = { ok: true; plan: PlanQuotaDto; changed: boolean } | { ok: false; status: 404 | 422; code: string; message: string };

/** Fija la cuota mensual de un plan (monedas o sin tope). Rige desde el próximo periodo de cada organización. */
export async function planQuotaUpdate(actor: Actor, planId: string, input: PlanQuotaInput): Promise<PlanQuotaOutcome> {
  const units = "unlimited" in input ? UNLIMITED : coinsToUnits(input.coins);
  const res = await setPlanQuota(actor, planId, units, input.note?.trim() || null);
  if (res.status === "not_found") return { ok: false, status: 404, code: "not_found", message: "Plan no encontrado" };
  if (res.status === "invalid") return { ok: false, status: 422, code: "invalid", message: "La cuota no es válida." };
  return { ok: true, plan: toPlanDto(res.plan), changed: res.status === "updated" };
}
