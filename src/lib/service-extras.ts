/**
 * Extras de un servicio: otros servicios del catálogo que el cliente puede sumar al reservar («Extras disponibles»),
 * cada uno con una cantidad. Lo elegido viaja como `{ idDelServicio: cantidad }`; el servidor recalcula duración y
 * monto desde el catálogo (nunca confía en lo que diga el navegador).
 */

/** Cuántos extras puede ofrecer un servicio. */
export const EXTRAS_MAX = 20;
/** Cantidad máxima de cada extra en una reserva. */
export const EXTRA_MAX_QTY = 5;
/** La duración total de una reserva con extras no pasa de esto (el tope de un evento). */
export const BOOKING_MAX_MINUTES = 480;

/** Un extra tal como lo ve el visitante. */
export type PublicExtra = {
  id: string;
  name: string;
  description: string | null;
  /** Ya formateado («S/ 3.00» o «Precio a consultar»). */
  priceText: string;
  /** 0 con precio variable (no suma al total). */
  priceCents: number;
  variable: boolean;
  /** 0 = sin duración definida (no alarga la cita). */
  durationMinutes: number;
  imageUrl: string | null;
};

/** `{ id: cantidad }` limpio: ids válidos, cantidades enteras de 1 a `EXTRA_MAX_QTY` (lo demás se descarta). */
export function normalizePicks(raw: unknown): Record<string, number> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [id, q] of Object.entries(raw as Record<string, unknown>)) {
    const n = typeof q === "number" ? q : Number(q);
    if (id && id.length <= 64 && Number.isInteger(n) && n >= 1) out[id] = Math.min(n, EXTRA_MAX_QTY);
    if (Object.keys(out).length >= EXTRAS_MAX) break;
  }
  return out;
}

/** `?extras=srv_a:2,srv_b:1` → `{ srv_a: 2, srv_b: 1 }`. */
export function parsePicksParam(param: string | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const part of (param ?? "").split(",")) {
    const [id, q] = part.split(":");
    if (id) out[id.trim()] = Number(q);
  }
  return normalizePicks(out);
}

/** `{ srv_a: 2 }` → `srv_a:2` (estable: ordenado por id). */
export const picksToParam = (picks: Record<string, number>): string =>
  Object.keys(picks)
    .sort()
    .map((id) => `${id}:${picks[id]}`)
    .join(",");

export type ExtraLine = { extra: PublicExtra; qty: number };

/** Lo elegido contra lo que el servicio ofrece. `unknown` = ids que ya no son un extra de este servicio. */
export function resolvePicks(offered: readonly PublicExtra[], picks: Record<string, number>): { lines: ExtraLine[]; unknown: string[]; minutes: number; cents: number; variable: boolean } {
  const byId = new Map(offered.map((e) => [e.id, e]));
  const lines: ExtraLine[] = [];
  const unknown: string[] = [];
  for (const [id, qty] of Object.entries(picks)) {
    const extra = byId.get(id);
    if (extra) lines.push({ extra, qty });
    else unknown.push(id);
  }
  return {
    lines,
    unknown,
    minutes: lines.reduce((n, l) => n + l.extra.durationMinutes * l.qty, 0),
    cents: lines.reduce((n, l) => n + l.extra.priceCents * l.qty, 0),
    variable: lines.some((l) => l.extra.variable),
  };
}

/** Texto de la nota de la cita: «Extras: Cejas con navaja ×1 (S/ 3.00); …». */
export function extrasNote(lines: readonly ExtraLine[]): string | null {
  if (lines.length === 0) return null;
  return `Extras: ${lines.map((l) => `${l.extra.name} ×${l.qty} (${l.extra.priceText})`).join("; ")}`;
}
