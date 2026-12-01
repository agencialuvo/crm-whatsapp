import { z } from "zod";

/**
 * 0106 — Galería de un servicio u oferta: reglas PURAS (sin base), compartidas por el servidor, la pantalla y las
 * pruebas. La base protege lo mismo por su cuenta (`service_media` / `combo_media` en `schema.ts`): `sort_order`
 * entre 0 y 5 y único por galería, y un medio no se repite.
 *
 * La galería solo ENLAZA medios de la biblioteca (no copia archivos) y es aparte de la portada (`image_media_id`).
 */

/** Tope de medios por servicio u oferta. Si cambia, cambia también el `check` de `sort_order` en la base. */
export const MAX_CATALOG_MEDIA = 6;

/** Qué tipos de la biblioteca entran en una galería: lo que se envía por WhatsApp como foto o video. */
export const CATALOG_MEDIA_KINDS = ["image", "video"] as const;
export type CatalogMediaKind = (typeof CATALOG_MEDIA_KINDS)[number];

export function isCatalogMediaKind(kind: string): kind is CatalogMediaKind {
  return (CATALOG_MEDIA_KINDS as readonly string[]).includes(kind);
}

/** Un enlace de la galería: qué medio y en qué posición (0 = el primero). */
export type CatalogMediaEntry = { mediaId: string; sortOrder: number };

const TOO_MANY = `Una galería admite hasta ${MAX_CATALOG_MEDIA} archivos.`;
const REPEATED = "Ese archivo ya está en la galería.";

const mediaId = z.string().trim().min(1, "Falta el archivo.");

/**
 * La galería COMPLETA como lista ordenada de ids (la forma en que la pantalla la manda): la posición en la lista es
 * el orden. Máximo 6 y sin repetidos.
 */
export const catalogMediaIdsSchema = z
  .array(mediaId)
  .max(MAX_CATALOG_MEDIA, TOO_MANY)
  .refine((ids) => new Set(ids).size === ids.length, REPEATED);

/** La galería como enlaces con su posición explícita: máximo 6, posiciones 0..5, sin medio ni posición repetidos. */
export const catalogMediaEntriesSchema = z
  .array(
    z.object({
      mediaId,
      sortOrder: z
        .number()
        .int()
        .min(0, "Posición inválida.")
        .max(MAX_CATALOG_MEDIA - 1, "Posición inválida."),
    })
  )
  .max(MAX_CATALOG_MEDIA, TOO_MANY)
  .superRefine((entries, ctx) => {
    if (new Set(entries.map((e) => e.mediaId)).size !== entries.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: REPEATED });
    }
    if (new Set(entries.map((e) => e.sortOrder)).size !== entries.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Dos archivos no pueden ocupar la misma posición." });
    }
  });

/** Lista ordenada de ids → enlaces con posiciones consecutivas 0..n-1. */
export function entriesFromIds(ids: readonly string[]): CatalogMediaEntry[] {
  return ids.map((id, i) => ({ mediaId: id, sortOrder: i }));
}

/**
 * Deja una galería en su forma canónica: ordenada por posición (empate = el orden en que llegó), sin medios
 * repetidos (queda el primero) y con posiciones consecutivas 0..n-1 (sin huecos al quitar uno). No recorta: que no
 * pase de 6 lo dicen los esquemas de arriba.
 */
export function normalizeCatalogMedia(
  entries: readonly { mediaId: string; sortOrder?: number | null }[]
): CatalogMediaEntry[] {
  const seen = new Set<string>();
  return entries
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.e.sortOrder ?? Number.MAX_SAFE_INTEGER) || a.i - b.i)
    .filter(({ e }) => {
      if (seen.has(e.mediaId)) return false;
      seen.add(e.mediaId);
      return true;
    })
    .map(({ e }, i) => ({ mediaId: e.mediaId, sortOrder: i }));
}

/** Mueve un medio a otra posición (acotada a la galería) y renumera. Un id que no está deja la galería igual. */
export function moveCatalogMedia(
  entries: readonly CatalogMediaEntry[],
  mediaIdToMove: string,
  toIndex: number
): CatalogMediaEntry[] {
  const ordered = normalizeCatalogMedia(entries).map((e) => e.mediaId);
  const from = ordered.indexOf(mediaIdToMove);
  if (from < 0) return entriesFromIds(ordered);
  ordered.splice(from, 1);
  const to = Math.max(0, Math.min(ordered.length, Math.trunc(toIndex)));
  ordered.splice(to, 0, mediaIdToMove);
  return entriesFromIds(ordered);
}

/* ------------------------- qué se puede enlazar ------------------------- */

/** Lo que la regla necesita saber de cada medio elegido (lo arma el servidor con la fila y `estadoDeEnvio`). */
export type GalleryCandidate = {
  id: string;
  name: string;
  kind: string;
  /** `ready` = subida confirmada; `pending` = aún no (no se lista ni se envía). */
  status: string;
  /** WhatsApp no lo puede enviar y no podrá sin hacer algo. Un video que se está optimizando NO cuenta. */
  noEnviable: boolean;
};

export type GalleryProblemCode = "gallery_media_not_found" | "gallery_media_invalid" | "gallery_media_not_sendable";
export type GalleryProblem = { code: GalleryProblemCode; mediaId: string; name: string | null };

/**
 * ¿Se puede guardar esta galería? Devuelve el PRIMER problema (en el orden elegido) o `null`:
 *  - `gallery_media_not_found`: no está en la biblioteca de ESTE negocio (o se borró);
 *  - `gallery_media_invalid`: no es imagen ni video, o su subida no se confirmó;
 *  - `gallery_media_not_sendable`: WhatsApp no podría enviarlo. Se perdona si YA estaba en la galería (un medio que
 *    dejó de ser enviable no bloquea guardar el resto del formulario: la pantalla lo avisa), y un video que se está
 *    optimizando se acepta (estará listo para cuando se envíe).
 */
export function checkGallerySelection(
  ids: readonly string[],
  found: readonly GalleryCandidate[],
  previousIds: readonly string[] = []
): GalleryProblem | null {
  const byId = new Map(found.map((m) => [m.id, m]));
  const before = new Set(previousIds);
  for (const id of ids) {
    const m = byId.get(id);
    if (!m) return { code: "gallery_media_not_found", mediaId: id, name: null };
    if (m.status !== "ready" || !isCatalogMediaKind(m.kind)) {
      return { code: "gallery_media_invalid", mediaId: id, name: m.name };
    }
    if (m.noEnviable && !before.has(id)) return { code: "gallery_media_not_sendable", mediaId: id, name: m.name };
  }
  return null;
}

/** El mensaje para la persona (lo devuelve la API con el 422). */
export function galleryProblemMessage(p: GalleryProblem): string {
  const cual = p.name ? `«${p.name}»` : "Uno de los archivos";
  switch (p.code) {
    case "gallery_media_not_found":
      return "Uno de los archivos de la galería ya no está en tu biblioteca. Quítalo y vuelve a guardar.";
    case "gallery_media_invalid":
      return `${cual} no se puede poner en la galería: solo se admiten imágenes y videos ya subidos.`;
    case "gallery_media_not_sendable":
      return `${cual} no se puede enviar por WhatsApp (formato o peso). Elige otro o, en Medios, reintenta la optimización.`;
  }
}
