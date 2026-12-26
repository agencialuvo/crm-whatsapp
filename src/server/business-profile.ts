import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { cleanSocials } from "@/lib/business-page";
import { normalizeProfile, type BusinessProfile, type ProfilePut } from "@/lib/business-profile";

/**
 * El perfil del negocio vive en `organization.metadata.profile` (JSON de Better Auth, junto a `branding`). Cada
 * lectura y escritura es de UNA organización por su id; al guardar se conserva todo lo demás de `metadata`.
 */

export function parseOrgMetadata(metadata: string | null): Record<string, unknown> {
  if (!metadata) return {};
  try {
    const parsed = JSON.parse(metadata) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function getBusinessProfile(organizationId: string): Promise<BusinessProfile> {
  const [row] = await getDb()
    .select({ metadata: schema.organization.metadata })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  return normalizeProfile(parseOrgMetadata(row?.metadata ?? null).profile);
}

/** Guarda lo que llegó (un campo ausente conserva lo que había; uno vacío lo borra). Devuelve el perfil resultante. */
export async function saveBusinessProfile(organizationId: string, patch: ProfilePut): Promise<BusinessProfile> {
  const db = getDb();
  const [row] = await db
    .select({ metadata: schema.organization.metadata })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  const meta = parseOrgMetadata(row?.metadata ?? null);
  const current = normalizeProfile(meta.profile);
  const next = normalizeProfile({
    ...current,
    ...patch,
    // Las redes se reemplazan completas (quitar una = mandarla vacía), no se mezclan con las viejas.
    socials: patch.socials !== undefined ? cleanSocials(patch.socials) : current.socials,
  });
  meta.profile = next;
  await db
    .update(schema.organization)
    .set({ metadata: JSON.stringify(meta) })
    .where(eq(schema.organization.id, organizationId));
  return next;
}
