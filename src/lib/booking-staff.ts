/**
 * Selector de profesional de la reserva pública — reglas PURAS (sin base ni red).
 *
 * Cada persona del equipo se muestra con su disponibilidad REAL para el día que se está mirando:
 *  - `available`: puede atender (a la hora elegida, si ya se eligió una; si no, ese día).
 *  - `later`: ese día no puede a esa hora, pero sí más tarde/temprano (`firstUtc` es su primera hora libre).
 *  - `none`: ese día no atiende este servicio.
 */

export type StaffStatus = "available" | "later" | "none";

/** Un hueco reservable con quiénes lo pueden tomar (lo que devuelve el motor de la agenda). */
export type SlotWithStaff = { startUtc: string; staffIds: string[] };

export function staffStatusFor(input: {
  staffId: string;
  slots: readonly SlotWithStaff[];
  /** La hora ya elegida por el visitante (instante UTC), si la hay. */
  chosenStartUtc?: string | null;
}): { status: StaffStatus; firstUtc: string | null } {
  const mine = input.slots
    .filter((s) => s.staffIds.includes(input.staffId))
    .map((s) => s.startUtc)
    .sort();
  const firstUtc = mine[0] ?? null;
  if (!firstUtc) return { status: "none", firstUtc: null };
  if (!input.chosenStartUtc) return { status: "available", firstUtc };
  return mine.includes(input.chosenStartUtc) ? { status: "available", firstUtc } : { status: "later", firstUtc };
}

/** ¿Hay al menos un hueco ese día (con cualquiera)? Es el estado de «Cualquiera disponible». */
export function anyoneAvailable(slots: readonly SlotWithStaff[], chosenStartUtc?: string | null): boolean {
  return chosenStartUtc ? slots.some((s) => s.startUtc === chosenStartUtc) : slots.length > 0;
}

/** Iniciales para el avatar cuando la persona no tiene foto. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0]?.[0], parts[parts.length - 1]?.[0]] : [parts[0]?.[0], parts[0]?.[1]];
  return letters.filter(Boolean).join("").toUpperCase() || "?";
}
