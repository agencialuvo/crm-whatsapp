import { computeRepurchase, type RepurchaseDto } from "@/lib/salon/insights";
import type { ResolvedPeriod } from "@/server/analytics/period";
import { annotateReminders } from "@/server/business/repurchase-reminders";
import { loadCycleClients } from "@/server/business/visits";

/**
 * Módulo SALON — métricas de negocio del Panel, sacadas de `service_sale` y sus ítems (sin tablas
 * nuevas). Toda consulta pasa por `scoped()`. Las cuentas están en `src/lib/salon/insights.ts`.
 */

/**
 * El ciclo de recompra con TODO el historial de cada cliente identificado hasta el fin del periodo (el ciclo se mide con
 * visitas, no con las del periodo suelto). Una visita es un día con venta cobrada o cita realizada, sin el Laboratorio; los
 * días con descuento de cumpleaños y las visitas pegadas se dejan fuera de la frecuencia (ver `src/lib/salon/visits.ts`).
 * `asOf` es «hoy» (o el último día del periodo si ya pasó): de él salen los días sin venir.
 */
export async function getRepurchaseCycle(
  organizationId: string,
  period: ResolvedPeriod,
  asOf: string
): Promise<RepurchaseDto> {
  const clients = await loadCycleClients(organizationId, { timezone: period.timezone, before: period.end });
  // La lista completa: los ya recordados pasan al final ANTES de recortar a 5 (ver `annotateReminders`).
  const dto = computeRepurchase(clients, asOf, undefined, Number.POSITIVE_INFINITY);
  return annotateReminders(organizationId, dto, { timezone: period.timezone, asOf });
}
