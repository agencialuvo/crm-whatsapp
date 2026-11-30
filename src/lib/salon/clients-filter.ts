/**
 * Módulo SALON — los filtros propios de Clientes (bajo «Filtros»), PUROS: se aplican sobre la lista que ya
 * devolvió el servidor (acotada a la organización y, si hay rango, al periodo). Las fechas y la búsqueda
 * siguen yendo al servidor; esto solo afina lo cargado.
 */

/**
 * Visitas DEL PERIODO elegido (Clientes siempre tiene un rango, así que todos compraron al menos una vez en él:
 * no hay «sin compras»).
 */
export const VISIT_FILTERS = ["todas", "nuevos", "recurrentes"] as const;
export type VisitFilter = (typeof VISIT_FILTERS)[number];

export const BIRTHDAY_FILTERS = ["todos", "este_mes", "registrado", "sin_registrar"] as const;
export type BirthdayFilter = (typeof BIRTHDAY_FILTERS)[number];

export const VISIT_FILTER_LABELS: Record<VisitFilter, string> = {
  todas: "Todas",
  nuevos: "Una visita",
  recurrentes: "Recurrentes (2 o más)",
};

export const BIRTHDAY_FILTER_LABELS: Record<BirthdayFilter, string> = {
  todos: "Todos",
  este_mes: "Cumple este mes",
  registrado: "Con cumpleaños",
  sin_registrar: "Sin cumpleaños",
};

export type ClientFilters = { visits: VisitFilter; birthday: BirthdayFilter };
export const NO_CLIENT_FILTERS: ClientFilters = { visits: "todas", birthday: "todos" };

export function clientFiltersActive(f: ClientFilters): boolean {
  return f.visits !== "todas" || f.birthday !== "todos";
}

type FilterableClient = { visits: number; birthdayDay: number | null; birthdayMonth: number | null };

/** `today` = AAAA-MM-DD del NEGOCIO (de ahí sale «este mes», igual que los cumpleaños del Panel). */
export function filterClients<T extends FilterableClient>(clients: readonly T[], f: ClientFilters, today: string): T[] {
  if (!clientFiltersActive(f)) return clients as T[];
  const month = Number(today.slice(5, 7));
  return clients.filter((c) => {
    if (f.visits === "nuevos" && c.visits !== 1) return false;
    if (f.visits === "recurrentes" && c.visits < 2) return false;
    const hasBirthday = c.birthdayDay != null && c.birthdayMonth != null;
    if (f.birthday === "este_mes" && !(hasBirthday && c.birthdayMonth === month)) return false;
    if (f.birthday === "registrado" && !hasBirthday) return false;
    if (f.birthday === "sin_registrar" && hasBirthday) return false;
    return true;
  });
}
