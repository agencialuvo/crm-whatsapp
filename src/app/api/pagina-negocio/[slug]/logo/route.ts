import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { normalizeBranding } from "@/lib/branding";
import { LOGO_ASSET } from "@/lib/favicon";
import { agendaEnabled } from "@/server/agenda/flag";
import { parseOrgMetadata } from "@/server/business-profile";
import { readMediaFile } from "@/server/whatsapp/media";

export const dynamic = "force-dynamic";

/**
 * El logo del negocio para su Página de negocio PÚBLICA (sin sesión). Se resuelve por la dirección de la página, no por
 * la sesión: la ruta `/api/branding/logo` es de la organización de quien está conectado y, para un visitante, devolvería
 * el logo de otra marca. Solo existe si la página está activa; sin logo propio responde 404 (la página dibuja la inicial).
 * Mismas cabeceras defensivas que la ruta de marca: un SVG subido no puede ejecutar nada.
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const notFound = () => new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  if (!agendaEnabled()) return notFound();
  const { slug } = await params;
  const db = getDb();
  const [page] = await db
    .select({ organizationId: schema.businessPage.organizationId, status: schema.businessPage.status })
    .from(schema.businessPage)
    .where(eq(schema.businessPage.slug, slug.trim().toLowerCase()))
    .limit(1);
  if (!page || page.status !== "active") return notFound();
  const [org] = await db.select({ metadata: schema.organization.metadata }).from(schema.organization).where(eq(schema.organization.id, page.organizationId)).limit(1);
  const logo = normalizeBranding((parseOrgMetadata(org?.metadata ?? null).branding as Parameters<typeof normalizeBranding>[0]) ?? null).logo;
  if (!logo) return notFound();
  try {
    const buf = await readMediaFile(page.organizationId, LOGO_ASSET);
    return new Response(new Uint8Array(buf), {
      headers: {
        "content-type": logo.mime,
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
        "x-content-type-options": "nosniff",
        "cache-control": new URL(req.url).searchParams.has("v") ? "public, max-age=86400" : "public, max-age=60",
      },
    });
  } catch {
    return notFound();
  }
}
