/**
 * Artefactos — lo que el negocio comparte con sus clientes. Hoy existe UNO: el «Evento con calendario» (los tipos de
 * evento de `/api/event-types`); Formulario y Landing page están a la vista como «Próximamente», sin backend.
 *
 * Reglas puras (sin React ni base) para que una prueba afirme el filtrado sin dibujar nada.
 */
import type { EventTypeView } from "@/lib/event-types";

export const ARTIFACT_KINDS = {
  event: { label: "Evento con calendario", hint: "Tus clientes reservan un horario libre desde un enlace." },
  page: { label: "Página de negocio", hint: "Un escaparate público con tus servicios, equipo, horarios y contacto." },
  form: { label: "Formulario", hint: "Recoge datos de tus clientes con preguntas a tu medida." },
  landing: { label: "Landing page", hint: "Una página propia para compartir tu oferta." },
} as const;

/** Desde «Citas»: abre Artefactos con el formulario de un evento nuevo ya listo. */
export const CREATE_EVENT_HREF = "/artefactos?nuevo=evento";

export type ArtifactKind = keyof typeof ARTIFACT_KINDS;

/** Los filtros del listado. «Calendarios» es el tipo disponible hoy; «Activos» y «En pausa» filtran por estado. */
export const ARTIFACT_FILTERS = [
  { id: "all", label: "Todos" },
  { id: "calendars", label: "Calendarios" },
  { id: "active", label: "Activos" },
  { id: "paused", label: "En pausa" },
] as const;

export type ArtifactFilter = (typeof ARTIFACT_FILTERS)[number]["id"];

/** ¿La Página de negocio entra en este filtro? Es una sola por negocio y no es un calendario. */
export function pageMatchesFilter(filter: ArtifactFilter, status: "active" | "paused"): boolean {
  if (filter === "all") return true;
  if (filter === "calendars") return false;
  return filter === status;
}

/** Filtro por TIPO (fila «Tipo» del listado). Formulario y Landing están a la vista pero aún no existen: `soon`. */
export const ARTIFACT_TYPE_FILTERS = [
  { id: "all", label: "Todos", soon: false },
  { id: "event", label: "Calendarios", soon: false },
  { id: "page", label: "Páginas", soon: false },
  { id: "form", label: "Formularios", soon: true },
  { id: "landing", label: "Landing", soon: true },
] as const;
export type ArtifactTypeFilter = (typeof ARTIFACT_TYPE_FILTERS)[number]["id"];

/** Filtro por ESTADO (fila «Estado»). */
export const ARTIFACT_STATUS_FILTERS = [
  { id: "all", label: "Todos" },
  { id: "active", label: "Activos" },
  { id: "paused", label: "En pausa" },
] as const;
export type ArtifactStatusFilter = (typeof ARTIFACT_STATUS_FILTERS)[number]["id"];

/** ¿Un artefacto de ese tipo y estado entra con los dos filtros a la vez? */
export function matchesArtifactFilters(
  kind: ArtifactKind,
  status: "active" | "paused",
  type: ArtifactTypeFilter,
  state: ArtifactStatusFilter
): boolean {
  if (type !== "all" && type !== kind) return false;
  return state === "all" || state === status;
}

export function filterArtifacts<T extends Pick<EventTypeView, "status">>(items: readonly T[], filter: ArtifactFilter): T[] {
  switch (filter) {
    case "active":
      return items.filter((i) => i.status === "active");
    case "paused":
      return items.filter((i) => i.status === "paused");
    // Hoy todo artefacto es un calendario: el filtro existe para cuando haya más tipos.
    case "calendars":
    case "all":
      return [...items];
  }
}
