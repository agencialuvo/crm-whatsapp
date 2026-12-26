import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { priceLabel } from "@/lib/salon/format";
import { EXTRAS_MAX, type PublicExtra } from "@/lib/service-extras";
import { parseOrgMetadata } from "@/server/business-profile";
import { SalonError } from "@/server/business/http";

/**
 * Extras de cada servicio (qué otros servicios se pueden sumar al reservar). Viven en `organization.metadata`
 * (`serviceExtras`, id → lista de ids) y SIN migración: un servicio sin entrada no ofrece extras. Todo por organización.
 */
export const SERVICE_EXTRAS_KEY = "serviceExtras";

function normalizeMap(raw: unknown): Record<string, string[]> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [id, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const ids = [...new Set(list.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 64 && x !== id))].slice(0, EXTRAS_MAX);
    if (ids.length > 0) out[id] = ids;
  }
  return out;
}

export async function loadServiceExtras(organizationId: string): Promise<Record<string, string[]>> {
  const [org] = await getDb().select({ metadata: schema.organization.metadata }).from(schema.organization).where(eq(schema.organization.id, organizationId)).limit(1);
  return normalizeMap(parseOrgMetadata(org?.metadata ?? null)[SERVICE_EXTRAS_KEY]);
}

/** Fija los extras de un servicio de ESTA organización (`[]` = ninguno). Cada id debe ser otro servicio activo del negocio. */
export async function setServiceExtras(organizationId: string, serviceId: string, ids: string[]): Promise<string[]> {
  const db = getDb();
  const wanted = [...new Set(ids)].filter((id) => id !== serviceId).slice(0, EXTRAS_MAX);
  if (wanted.length > 0) {
    const rows = await db
      .select({ id: schema.service.id, active: schema.service.active, deletedAt: schema.service.deletedAt, isOther: schema.service.isOther })
      .from(schema.service)
      .where(scoped(schema.service.organizationId, organizationId));
    const ok = new Set(rows.filter((r) => r.active && !r.deletedAt && !r.isOther).map((r) => r.id));
    if (wanted.some((id) => !ok.has(id))) throw new SalonError("extras_invalid", 422, "Alguno de los extras elegidos ya no existe o está inactivo.");
  }
  const [org] = await db.select({ metadata: schema.organization.metadata }).from(schema.organization).where(eq(schema.organization.id, organizationId)).limit(1);
  const meta = parseOrgMetadata(org?.metadata ?? null);
  const map = normalizeMap(meta[SERVICE_EXTRAS_KEY]);
  if (wanted.length > 0) map[serviceId] = wanted;
  else delete map[serviceId];
  if (Object.keys(map).length > 0) meta[SERVICE_EXTRAS_KEY] = map;
  else delete meta[SERVICE_EXTRAS_KEY];
  await db.update(schema.organization).set({ metadata: JSON.stringify(meta) }).where(eq(schema.organization.id, organizationId));
  return wanted;
}

/** Los extras que hoy se pueden ofrecer de un servicio (solo servicios activos, vigentes y de esta organización). */
export async function publicExtrasOf(organizationId: string, serviceId: string, currency: string): Promise<PublicExtra[]> {
  const ids = (await loadServiceExtras(organizationId))[serviceId] ?? [];
  if (ids.length === 0) return [];
  const rows = await getDb()
    .select({
      id: schema.service.id,
      name: schema.service.name,
      description: schema.service.description,
      priceCents: schema.service.priceCents,
      priceMode: schema.service.priceMode,
      durationMinutes: schema.service.durationMinutes,
      imageMediaId: schema.service.imageMediaId,
      active: schema.service.active,
      deletedAt: schema.service.deletedAt,
      isOther: schema.service.isOther,
    })
    .from(schema.service)
    .where(scoped(schema.service.organizationId, organizationId));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r || !r.active || r.deletedAt || r.isOther) return [];
    return [
      {
        id: r.id,
        name: r.name,
        description: r.description,
        priceText: priceLabel(r.priceMode, r.priceCents, currency),
        priceCents: r.priceMode === "variable" ? 0 : r.priceCents,
        variable: r.priceMode === "variable",
        durationMinutes: r.durationMinutes ?? 0,
        imageUrl: r.imageMediaId ? `/api/medios/${r.imageMediaId}/archivo` : null,
      },
    ];
  });
}
