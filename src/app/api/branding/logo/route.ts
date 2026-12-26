import { getSessionOrNull } from "@/lib/auth/session";
import { readMediaFile } from "@/server/whatsapp/media";
import { getBrandingContext } from "@/server/branding";
import { DEFAULT_BRANDING } from "@/lib/branding";
import { LOGO_ASSET } from "@/lib/favicon";
import { DEFAULT_LOGO_SRC } from "@/lib/favicon-default";

export const dynamic = "force-dynamic";

/**
 * El logo del negocio (barra lateral, inicio de sesión). **Ruta pública**, igual que la del icono de la pestaña: el
 * login pinta el logo antes de que haya sesión. Mismas cabeceras defensivas: un SVG subido no puede ejecutar nada.
 */
export async function GET(req: Request) {
  const cacheable = new URL(req.url).searchParams.has("v");
  const session = await getSessionOrNull();
  const ctx = session ? await getBrandingContext(session.organizationId).catch(() => null) : null;
  const logo = ctx?.branding.logo ?? DEFAULT_BRANDING.logo ?? null;

  if (ctx?.organizationId && logo) {
    try {
      const buf = await readMediaFile(ctx.organizationId, LOGO_ASSET);
      return new Response(new Uint8Array(buf), {
        headers: {
          "content-type": logo.mime,
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
          "x-content-type-options": "nosniff",
          "cache-control": cacheable ? "private, max-age=31536000, immutable" : "private, max-age=60",
          vary: "cookie",
        },
      });
    } catch {
      // El archivo se perdió: se cae al logo de LIA en vez de dejar un hueco.
    }
  }
  return new Response(null, {
    status: 307,
    headers: { location: DEFAULT_LOGO_SRC, "cache-control": "private, max-age=60", vary: "cookie" },
  });
}
