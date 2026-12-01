import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  catalogMediaIdsSchema,
  checkGallerySelection,
  galleryProblemMessage,
  type GalleryCandidate,
} from "@/lib/salon/catalog-media";
import type { CatalogGalleryItemDto } from "@/lib/salon/types";
import { FOREIGN_KEY_VIOLATION, isPgError, SalonError } from "@/server/business/http";
import { estadoDeEnvio } from "@/server/medios/envio";

/**
 * 0106 — Galería del agente de servicios y ofertas: el ÚNICO escritor de `service_media` / `combo_media`.
 *
 * Se guarda dentro de la transacción del alta o la edición (`catalog.ts`): el servicio u oferta y su galería cambian
 * juntos o no cambia nada. La base protege lo esencial (tope de 6, sin repetidos, sin cruzar negocios); aquí se valida
 * además lo que la base no ve (listo, imagen o video, enviable por WhatsApp) y se responde 422 con un código claro en
 * vez de un 500. La portada (`image_media_id`) es aparte y no se toca.
 */

export type CatalogKind = "service" | "combo";
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Reader = Pick<ReturnType<typeof getDb>, "select">;
type MediaRow = typeof schema.mediaLibraryItem.$inferSelect;

const NOT_FOUND: Record<CatalogKind, string> = {
  service: "El servicio no existe",
  combo: "La oferta no existe",
};

/** El DTO de un medio de la galería (los mismos criterios de envío que la biblioteca). */
export function galleryItemOf(m: MediaRow): CatalogGalleryItemDto {
  const e = estadoDeEnvio(m);
  return {
    mediaId: m.id,
    nombre: m.name,
    tipo: m.kind,
    ruta: `/api/medios/${m.id}/archivo`,
    envio: e.envio,
    urlVariante: m.variantStatus === "ready" ? `/api/medios/${m.id}/archivo?version=whatsapp` : null,
    noEnviable: e.noEnviable,
    varianteEstado: m.variantStatus,
    varianteError: m.variantStatus === "failed" ? m.variantError : null,
  };
}

/**
 * Bloquea la fila del servicio u oferta hasta el fin de la transacción (`FOR UPDATE`): dos guardados a la vez se
 * ordenan en vez de mezclar sus galerías. Un servicio archivado (0104) ya no existe para el catálogo: 404.
 */
async function lockItem(tx: Tx, organizationId: string, kind: CatalogKind, itemId: string): Promise<void> {
  const rows =
    kind === "service"
      ? await tx
          .select({ id: schema.service.id })
          .from(schema.service)
          .where(
            scoped(
              schema.service.organizationId,
              organizationId,
              eq(schema.service.id, itemId),
              isNull(schema.service.deletedAt)
            )
          )
          .for("update")
      : await tx
          .select({ id: schema.combo.id })
          .from(schema.combo)
          .where(scoped(schema.combo.organizationId, organizationId, eq(schema.combo.id, itemId)))
          .for("update");
  if (rows.length === 0) throw new SalonError("not_found", 404, NOT_FOUND[kind]);
}

/** Los ids de la galería actual, en orden. */
async function currentIds(db: Reader, organizationId: string, kind: CatalogKind, itemId: string): Promise<string[]> {
  const rows =
    kind === "service"
      ? await db
          .select({ mediaId: schema.serviceMedia.mediaId })
          .from(schema.serviceMedia)
          .where(scoped(schema.serviceMedia.organizationId, organizationId, eq(schema.serviceMedia.serviceId, itemId)))
          .orderBy(asc(schema.serviceMedia.sortOrder))
      : await db
          .select({ mediaId: schema.comboMedia.mediaId })
          .from(schema.comboMedia)
          .where(scoped(schema.comboMedia.organizationId, organizationId, eq(schema.comboMedia.comboId, itemId)))
          .orderBy(asc(schema.comboMedia.sortOrder));
  return rows.map((r) => r.mediaId);
}

/**
 * Reemplaza la galería de un servicio u oferta por `ids` (en ese orden; `[]` la vacía). Dentro de la transacción de
 * quien llama:
 *  1. bloquea la fila del servicio u oferta (404 si no existe o está archivado);
 *  2. lee los medios elegidos SOLO de esta organización (`scoped()`) y los bloquea en modo compartido (`FOR SHARE`):
 *     nadie los borra hasta que termine;
 *  3. valida con la regla pura (`checkGallerySelection`) → 422 `gallery_media_not_found` / `gallery_media_invalid` /
 *     `gallery_media_not_sendable`. `prevIds` (por defecto, la galería actual) son los que ya estaban: esos no se
 *     rechazan por haber dejado de ser enviables;
 *  4. borra los enlaces e inserta los nuevos en orden 0..n-1. Una clave foránea rota (no debería, por el paso 2) se
 *     responde como `gallery_media_not_found`, nunca como 500.
 */
export async function setCatalogGallery(
  tx: Tx,
  organizationId: string,
  kind: CatalogKind,
  itemId: string,
  ids: readonly string[],
  prevIds?: readonly string[]
): Promise<void> {
  const parsed = catalogMediaIdsSchema.safeParse(ids);
  if (!parsed.success) {
    throw new SalonError("gallery_invalid", 422, parsed.error.issues[0]?.message ?? "La galería no es válida.");
  }
  const wanted = parsed.data;
  await lockItem(tx, organizationId, kind, itemId);
  const before = prevIds ?? (await currentIds(tx, organizationId, kind, itemId));

  const rows =
    wanted.length === 0
      ? []
      : await tx
          .select()
          .from(schema.mediaLibraryItem)
          .where(
            scoped(schema.mediaLibraryItem.organizationId, organizationId, inArray(schema.mediaLibraryItem.id, wanted))
          )
          .for("share");
  const candidates: GalleryCandidate[] = rows.map((m) => ({
    id: m.id,
    name: m.name,
    kind: m.kind,
    status: m.status,
    noEnviable: estadoDeEnvio(m).noEnviable,
  }));
  const problem = checkGallerySelection(wanted, candidates, before);
  if (problem) throw new SalonError(problem.code, 422, galleryProblemMessage(problem));

  try {
    if (kind === "service") {
      await tx
        .delete(schema.serviceMedia)
        .where(and(eq(schema.serviceMedia.organizationId, organizationId), eq(schema.serviceMedia.serviceId, itemId)));
      if (wanted.length > 0) {
        await tx
          .insert(schema.serviceMedia)
          .values(wanted.map((mediaId, i) => ({ organizationId, serviceId: itemId, mediaId, sortOrder: i })));
      }
    } else {
      await tx
        .delete(schema.comboMedia)
        .where(and(eq(schema.comboMedia.organizationId, organizationId), eq(schema.comboMedia.comboId, itemId)));
      if (wanted.length > 0) {
        await tx
          .insert(schema.comboMedia)
          .values(wanted.map((mediaId, i) => ({ organizationId, comboId: itemId, mediaId, sortOrder: i })));
      }
    }
  } catch (err) {
    if (isPgError(err, FOREIGN_KEY_VIOLATION)) {
      throw new SalonError(
        "gallery_media_not_found",
        422,
        galleryProblemMessage({ code: "gallery_media_not_found", mediaId: "", name: null })
      );
    }
    throw err;
  }
}

/**
 * Las galerías de TODO el catálogo de un tipo, en una consulta (sin N+1): `itemId → medios en orden`. Los
 * servicios u ofertas sin galería no aparecen (quien la usa pone `[]`).
 */
export async function catalogGalleryMap(
  organizationId: string,
  kind: CatalogKind,
  db: Reader = getDb()
): Promise<Map<string, CatalogGalleryItemDto[]>> {
  const out = new Map<string, CatalogGalleryItemDto[]>();
  const push = (itemId: string, m: MediaRow) => {
    const list = out.get(itemId) ?? [];
    list.push(galleryItemOf(m));
    out.set(itemId, list);
  };
  if (kind === "service") {
    const rows = await db
      .select({ itemId: schema.serviceMedia.serviceId, media: schema.mediaLibraryItem })
      .from(schema.serviceMedia)
      .innerJoin(
        schema.mediaLibraryItem,
        and(
          eq(schema.mediaLibraryItem.id, schema.serviceMedia.mediaId),
          eq(schema.mediaLibraryItem.organizationId, schema.serviceMedia.organizationId)
        )
      )
      .where(scoped(schema.serviceMedia.organizationId, organizationId))
      .orderBy(asc(schema.serviceMedia.serviceId), asc(schema.serviceMedia.sortOrder));
    for (const r of rows) push(r.itemId, r.media);
  } else {
    const rows = await db
      .select({ itemId: schema.comboMedia.comboId, media: schema.mediaLibraryItem })
      .from(schema.comboMedia)
      .innerJoin(
        schema.mediaLibraryItem,
        and(
          eq(schema.mediaLibraryItem.id, schema.comboMedia.mediaId),
          eq(schema.mediaLibraryItem.organizationId, schema.comboMedia.organizationId)
        )
      )
      .where(scoped(schema.comboMedia.organizationId, organizationId))
      .orderBy(asc(schema.comboMedia.comboId), asc(schema.comboMedia.sortOrder));
    for (const r of rows) push(r.itemId, r.media);
  }
  return out;
}

/** La galería de UN servicio u oferta, en orden (para devolverla tras guardar). */
export async function galleryOf(
  db: Reader,
  organizationId: string,
  kind: CatalogKind,
  itemId: string
): Promise<CatalogGalleryItemDto[]> {
  const link = kind === "service" ? schema.serviceMedia : schema.comboMedia;
  const itemCol = kind === "service" ? schema.serviceMedia.serviceId : schema.comboMedia.comboId;
  const rows = await db
    .select({ media: schema.mediaLibraryItem })
    .from(link)
    .innerJoin(
      schema.mediaLibraryItem,
      and(eq(schema.mediaLibraryItem.id, link.mediaId), eq(schema.mediaLibraryItem.organizationId, link.organizationId))
    )
    .where(scoped(link.organizationId, organizationId, eq(itemCol, itemId)))
    .orderBy(asc(link.sortOrder));
  return rows.map((r) => galleryItemOf(r.media));
}
