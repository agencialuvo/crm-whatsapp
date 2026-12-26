import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import {
  DEFAULT_BRANDING,
  LEGACY_DEFAULT_NAME,
  normalizeBranding,
  type Branding,
} from "@/lib/branding";

/** Marca guardada en organization.metadata (JSON de Better Auth). */

function parseMetadata(metadata: string | null): Record<string, unknown> {
  if (!metadata) return {};
  try {
    const parsed = JSON.parse(metadata) as unknown;
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Marca + a qué organización pertenece.
 *
 * El icono se guarda como archivo (R2 si está activo, si no `MEDIA_DIR/{organizationId}/favicon`; ver `favicon-store.ts`), así
 * que servirlo necesita el id — y la ruta que lo sirve es pública (el login
 * también tiene pestaña), donde no hay sesión de la que sacarlo.
 */
export async function getBrandingContext(
  organizationId?: string | null
): Promise<{ organizationId: string | null; branding: Branding }> {
  const db = getDb();
  const rows = organizationId
    ? await db
        .select({ id: schema.organization.id, metadata: schema.organization.metadata })
        .from(schema.organization)
        .where(eq(schema.organization.id, organizationId))
        .limit(1)
    : // Sin sesión (login, layout raíz): la única organización de la instancia.
      await db
        .select({ id: schema.organization.id, metadata: schema.organization.metadata })
        .from(schema.organization)
        .limit(1);
  if (!rows[0]) return { organizationId: null, branding: DEFAULT_BRANDING };
  const meta = parseMetadata(rows[0].metadata);
  return {
    organizationId: rows[0].id,
    branding: normalizeBranding(
      (meta.branding as Partial<Branding> | undefined) ?? null
    ),
  };
}

export async function getBranding(
  organizationId?: string | null
): Promise<Branding> {
  return (await getBrandingContext(organizationId)).branding;
}

/**
 * La marca con la que se le habla a UNA persona (sus correos): la de SU negocio, no la de «la única
 * organización de la instancia» — con varios negocios eso devolvía el primero que hubiera, y los
 * correos de todos salían a nombre de otro. Sin negocio todavía (un registro sin verificar) o
 * sin cuenta, la marca de la plataforma (`DEFAULT_BRANDING`).
 */
export async function getBrandingForUser(userId: string | null | undefined): Promise<Branding> {
  if (!userId) return DEFAULT_BRANDING;
  const [row] = await getDb()
    .select({ metadata: schema.organization.metadata })
    .from(schema.member)
    .innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt))
    .limit(1);
  if (!row) return DEFAULT_BRANDING;
  const meta = parseMetadata(row.metadata);
  return normalizeBranding((meta.branding as Partial<Branding> | undefined) ?? null);
}

/** Igual, por correo (el restablecimiento solo conoce la dirección). Una dirección sin cuenta → marca de la plataforma. */
export async function getBrandingForEmail(email: string): Promise<Branding> {
  const [row] = await getDb()
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(sql`lower(${schema.user.email}) = ${email.trim().toLowerCase()}`)
    .limit(1);
  return getBrandingForUser(row?.id);
}

export async function saveBranding(
  organizationId: string,
  branding: Branding
): Promise<void> {
  const db = getDb();
  const rows = await db
    .select({ metadata: schema.organization.metadata })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  const meta = parseMetadata(rows[0]?.metadata ?? null);
  meta.branding = normalizeBranding(branding);
  await db
    .update(schema.organization)
    .set({ metadata: JSON.stringify(meta) })
    .where(eq(schema.organization.id, organizationId));
}

/**
 * Deja el nombre de la organización igual al de la marca (Perfil → «Nombre del negocio»), para que todo el
 * sistema —pantallas internas, Super Admin, invitaciones— hable del mismo negocio y no de «Negocio de …».
 * El nombre por defecto («LIA») o el antiguo no cuentan como nombre elegido: no pisan nada. El slug no cambia
 * (los enlaces públicos ya compartidos siguen funcionando).
 */
export async function syncOrganizationName(organizationId: string, brandName: string): Promise<void> {
  const name = brandName.trim();
  if (!name || name === DEFAULT_BRANDING.name || name === LEGACY_DEFAULT_NAME) return;
  await getDb()
    .update(schema.organization)
    .set({ name })
    .where(and(eq(schema.organization.id, organizationId), ne(schema.organization.name, name)));
}

/** La zona horaria elegida en Marca (null = no se ha elegido: manda la de la agenda o la de por defecto). */
export async function getBrandingTimezone(organizationId: string): Promise<string | null> {
  return (await getBranding(organizationId)).timezone ?? null;
}

/** Guarda la zona horaria del negocio en su marca, sin tocar lo demás (nombre, color, moneda, icono). */
export async function saveBrandingTimezone(organizationId: string, timezone: string): Promise<void> {
  const actual = await getBranding(organizationId);
  await saveBranding(organizationId, { ...actual, timezone });
}
