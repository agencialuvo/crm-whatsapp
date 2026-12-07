/**
 * Monedas (IA y WhatsApp) — la puerta única. Todo el que necesite medir, cobrar, abonar o consultar saldo entra por
 * aquí; nadie fuera de `src/server/credits/` escribe las tablas `credit_*` (lo vigila `credits-guard.test.ts`).
 *
 * Con `CREDITS` apagada (lo normal) nada de esto toca la base ni cambia el comportamiento del sistema.
 */

export { creditsEnabled, parseCreditsFlag } from "./flag";
export {
  adjustCredits,
  adjustPeriodQuota,
  applyTopup,
  configureCut,
  expirePeriodQuota,
  grantPeriodQuota,
  refundTopup,
  spendCredits,
  type OpResult,
  type OpStatus,
  type SpendResult,
} from "./ledger";
export { recordUsage, usageSummary, type UsageInput, type UsageResult, type UsageSummaryRow } from "./usage";
export { claimAlert, checkCredit, getAlertState, getCreditBalance, getPeriodSpend, type AlertState, type CreditBalance, type PeriodSpend } from "./queries";
export { priceFor, clearRateCache } from "./pricing";
export {
  listPlanQuotas,
  listRateHistory,
  setPlanQuota,
  setRateVersion,
  type PlanQuotaResult,
  type PlanQuotaView,
  type PricingActor,
  type RateSetInput,
  type RateSetResult,
  type RateVersionView,
} from "./pricing-admin";
export { createPack, getPack, listPacks, updatePack, type PackActor, type PackInput, type PackResult, type PackRow } from "./packs";
export { closePendingTopup, createTopupIntent, ensureDefaultRates, getRate, getTopup, noteTopupIssue, setRate, setTopupGateway, TOPUP_TTL_MS, type RateRow, type TopupRow } from "./catalog";
export { reconcileCredits, type Drift, type ReconcileResult } from "./reconcile";
export {
  calibrationReport,
  orgCreditDetail,
  type AccountView,
  type CalibrationReport,
  type LedgerEntryView,
  type OrgCalibrationRow,
  type OrgCreditDetail,
  type ServiceUsage,
  type WouldCutView,
} from "./report";
export type { Balance } from "./internal";
