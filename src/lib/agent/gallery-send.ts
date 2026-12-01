/**
 * Acción `send_media` del agente — QUÉ medios de la galería de un servicio u oferta se envían en este turno. Pura:
 * la comparten el pipeline y sus pruebas.
 *
 * El modelo solo dice el ítem (`itemId`) y cuántos quiere (`count`); nunca nombra un archivo. Los medios salen de la
 * galería de ESE ítem, en su orden, y se descarta lo que no se puede enviar ahora y lo que ya se le envió a esta
 * persona en las últimas 24 h (no repetir). Topes: 3 por turno y 10 por conversación cada 24 h.
 */

/** Máximo de medios en un turno (también el máximo de `count`). */
export const MAX_MEDIA_PER_TURN = 3;
/** Máximo de medios que el agente envía a una conversación en 24 h. */
export const MAX_MEDIA_PER_CONVERSATION = 10;
/** Ventana de los dos topes de conversación (cuántos y no repetir). */
export const MEDIA_WINDOW_MS = 24 * 60 * 60 * 1000;

export type GalleryMediaForSend = { mediaId: string; sendable: boolean };

export type GalleryPick =
  | { mediaIds: string[]; reason: null }
  | { mediaIds: []; reason: "no_gallery" | "nothing_new" | "conversation_cap" };

/**
 * Los medios a enviar, en el orden de la galería:
 *  - `no_gallery`: el ítem no tiene nada que se pueda enviar ahora;
 *  - `conversation_cap`: esta conversación ya recibió 10 medios del agente en 24 h;
 *  - `nothing_new`: todo lo enviable ya se le envió en 24 h.
 * `count` se acota a 1..3 y a lo que queda del tope de la conversación.
 */
export function pickGalleryMedia(input: {
  gallery: readonly GalleryMediaForSend[];
  count?: number | null;
  /** Medios (de la biblioteca) que el agente ya envió a esta conversación en 24 h. */
  alreadySent: ReadonlySet<string>;
  /** Cuántos medios envió el agente a esta conversación en 24 h. */
  sentInWindow: number;
}): GalleryPick {
  const sendable = input.gallery.filter((g) => g.sendable);
  if (sendable.length === 0) return { mediaIds: [], reason: "no_gallery" };
  const remaining = MAX_MEDIA_PER_CONVERSATION - Math.max(0, input.sentInWindow);
  if (remaining <= 0) return { mediaIds: [], reason: "conversation_cap" };
  const fresh = sendable.filter((g) => !input.alreadySent.has(g.mediaId));
  if (fresh.length === 0) return { mediaIds: [], reason: "nothing_new" };
  const wanted = Math.min(
    Math.max(1, Math.trunc(input.count ?? 1) || 1),
    MAX_MEDIA_PER_TURN,
    remaining
  );
  return { mediaIds: fresh.slice(0, wanted).map((g) => g.mediaId), reason: null };
}
