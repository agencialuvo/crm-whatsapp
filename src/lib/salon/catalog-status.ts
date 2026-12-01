/**
 * 0104 — El filtro «Activos / Desactivados» de la lista de Servicios. Por defecto se ven los activos: un servicio
 * desactivado no estorba en el día a día, pero sigue a un clic para reactivarlo. Los ARCHIVADOS (eliminados con
 * historial) ni siquiera llegan a la pantalla: el servidor no los devuelve.
 */

export const CATALOG_STATUSES = ["activos", "desactivados"] as const;
export type CatalogStatus = (typeof CATALOG_STATUSES)[number];

export const CATALOG_STATUS_LABELS: Record<CatalogStatus, string> = {
  activos: "Activos",
  desactivados: "Desactivados",
};

export function byCatalogStatus<T extends { active: boolean }>(items: readonly T[], status: CatalogStatus): T[] {
  return items.filter((i) => (status === "activos" ? i.active : !i.active));
}

/** Cuántos hay de cada estado (para mostrarlo en el selector). */
export function countByCatalogStatus(items: readonly { active: boolean }[]): Record<CatalogStatus, number> {
  const activos = items.filter((i) => i.active).length;
  return { activos, desactivados: items.length - activos };
}
