/**
 * 0104 — Cómo se NOMBRA un servicio en el historial y los reportes. Un servicio eliminado que ya tenía
 * historial queda archivado (`service.deleted_at` no nulo): sus ventas, ítems y citas siguen apuntándole, pero
 * se muestra como «Servicio sin nombre». «Otro» no pasa por aquí (se muestra «Otro: …») y nunca se archiva.
 *
 * Solo cambia la ETIQUETA al leer: montos, comisiones y cierres de Caja están guardados en cada venta y turno.
 */

export const ARCHIVED_SERVICE_LABEL = "Servicio sin nombre";

/**
 * Id con el que el ranking del Panel junta TODOS los servicios archivados en una sola fila (no hay un servicio
 * real con ese id: los reales llevan el prefijo `srv_` seguido de un nanoid).
 */
export const ARCHIVED_SERVICE_ID = "srv_archivado";

/** El nombre a mostrar de un servicio; `null`/`undefined` si no hay servicio (p. ej. la venta es de una oferta). */
export function serviceDisplayName(
  svc: { name: string | null; deletedAt: Date | string | null } | null | undefined
): string | null {
  if (!svc || svc.name === null) return null;
  return svc.deletedAt ? ARCHIVED_SERVICE_LABEL : svc.name;
}
