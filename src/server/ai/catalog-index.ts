import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  buildCatalogIndex,
  MAX_CATALOG_INDEX,
  type CatalogIndex,
  type CatalogItemKind,
} from "@/lib/agent/catalog-index";
import { getBranding } from "@/server/branding";
import { resolverEnvio } from "@/server/medios/envio";

/**
 * El índice corto del catálogo para el turno del agente (`src/lib/agent/catalog-index.ts`): servicios activos (ni
 * «Otro» ni archivados) y ofertas activas, con su precio, su duración y cuántos medios de su galería se pueden
 * enviar AHORA por WhatsApp. Pocas consultas y acotadas; quien llama decide qué hacer si falla (el turno sigue).
 *
 * `only` = solo ese servicio u oferta (anuncio EXCLUSIVO: el agente no ve el resto del catálogo).
 */
export async function loadCatalogIndex(
  organizationId: string,
  opts: { only?: { kind: CatalogItemKind; id: string } | null } = {}
): Promise<CatalogIndex> {
  const db = getDb();
  const only = opts.only ?? null;
  const services =
    only && only.kind !== "service"
      ? []
      : await db
          .select({
            id: schema.service.id,
            name: schema.service.name,
            priceCents: schema.service.priceCents,
            priceMode: schema.service.priceMode,
            durationMinutes: schema.service.durationMinutes,
          })
          .from(schema.service)
          .where(
            scoped(
              schema.service.organizationId,
              organizationId,
              and(
                eq(schema.service.active, true),
                // «Otro» (el cobro a criterio) no es una oferta del negocio: el agente no lo lista ni le inventa precio.
                eq(schema.service.isOther, false),
                isNull(schema.service.deletedAt),
                only ? eq(schema.service.id, only.id) : undefined
              )
            )
          )
          .orderBy(asc(schema.service.name));
  const combos =
    only && only.kind !== "combo"
      ? []
      : await db
          .select({
            id: schema.combo.id,
            name: schema.combo.name,
            priceCents: schema.combo.priceCents,
            durationMinutes: schema.combo.durationMinutes,
          })
          .from(schema.combo)
          .where(
            scoped(
              schema.combo.organizationId,
              organizationId,
              and(eq(schema.combo.active, true), only ? eq(schema.combo.id, only.id) : undefined)
            )
          )
          .orderBy(asc(schema.combo.name));
  if (services.length === 0 && combos.length === 0) return { items: [], omitted: 0 };

  const { currency } = await getBranding(organizationId);
  // Solo las galerías de lo que entra al índice.
  const index = buildCatalogIndex({ services, combos, currency, max: MAX_CATALOG_INDEX });
  const galleryCounts = await sendableGalleryCounts(
    organizationId,
    index.items.filter((i) => i.kind === "service").map((i) => i.id),
    index.items.filter((i) => i.kind === "combo").map((i) => i.id)
  );
  return buildCatalogIndex({ services, combos, currency, galleryCounts, max: MAX_CATALOG_INDEX });
}

/** Cuántos medios de cada galería se pueden enviar AHORA (listos y que WhatsApp acepta: `resolverEnvio`). */
async function sendableGalleryCounts(
  organizationId: string,
  serviceIds: string[],
  comboIds: string[]
): Promise<Map<string, number>> {
  const db = getDb();
  const out = new Map<string, number>();
  const m = schema.mediaLibraryItem;
  const cols = {
    status: m.status,
    kind: m.kind,
    mimeType: m.mimeType,
    sizeBytes: m.sizeBytes,
    variantStatus: m.variantStatus,
    variantMimeType: m.variantMimeType,
    variantSizeBytes: m.variantSizeBytes,
    variantStorageKey: m.variantStorageKey,
    variantError: m.variantError,
  };
  const add = (itemId: string, row: Parameters<typeof resolverEnvio>[0] & { status: string }) => {
    if (row.status !== "ready" || !resolverEnvio(row).ok) return;
    out.set(itemId, (out.get(itemId) ?? 0) + 1);
  };
  if (serviceIds.length > 0) {
    const rows = await db
      .select({ itemId: schema.serviceMedia.serviceId, ...cols })
      .from(schema.serviceMedia)
      .innerJoin(
        m,
        and(eq(m.id, schema.serviceMedia.mediaId), eq(m.organizationId, schema.serviceMedia.organizationId))!
      )
      .where(scoped(schema.serviceMedia.organizationId, organizationId, inArray(schema.serviceMedia.serviceId, serviceIds)));
    for (const r of rows) add(r.itemId, r);
  }
  if (comboIds.length > 0) {
    const rows = await db
      .select({ itemId: schema.comboMedia.comboId, ...cols })
      .from(schema.comboMedia)
      .innerJoin(
        m,
        and(eq(m.id, schema.comboMedia.mediaId), eq(m.organizationId, schema.comboMedia.organizationId))!
      )
      .where(scoped(schema.comboMedia.organizationId, organizationId, inArray(schema.comboMedia.comboId, comboIds)));
    for (const r of rows) add(r.itemId, r);
  }
  return out;
}
