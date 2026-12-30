import { z } from "zod";
import { apiError, withAuth } from "@/lib/api";
import { MAX_LOGO_BYTES, sniffFaviconMime } from "@/lib/favicon";
import { getBranding, saveBranding } from "@/server/branding";
import { guardarLogo, quitarLogo } from "@/server/favicon-store";
import { desdeGaleria, espejarEnMedios } from "@/server/medios/espejo";

export const dynamic = "force-dynamic";

/**
 * Subir el LOGO del negocio (aparte del icono de la pestaña). Cuerpo crudo con su `content-type`, igual que el icono;
 * el formato sale de los BYTES, no de lo que declare el cliente.
 */
export const PUT = withAuth(async (session, req: Request) => {
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede cambiar la marca");
  }
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength === 0) return apiError(422, "empty", "No llegó ningún archivo");
  if (buf.byteLength > MAX_LOGO_BYTES) {
    return apiError(413, "too_large", `El logo no puede pasar de ${Math.round(MAX_LOGO_BYTES / 1024)} KB`);
  }
  const mime = sniffFaviconMime(buf);
  if (!mime) return apiError(422, "unsupported", "Formato no reconocido. Usa PNG, SVG, JPEG o WebP.");

  await guardarLogo(session.organizationId, buf, mime);
  const branding = await getBranding(session.organizationId);
  // Marca de tiempo (no contador): al quitar el logo no queda dónde recordar por cuál íbamos.
  const logo = { mime, version: Date.now() };
  await saveBranding(session.organizationId, { ...branding, logo });
  // Subido desde el equipo: también queda en la biblioteca de Medios (no si se eligió de ahí).
  if (!desdeGaleria(req)) {
    await espejarEnMedios({ organizationId: session.organizationId, userId: session.userId, data: buf, nombre: "Logo del negocio" });
  }
  return Response.json({ logo });
});

/** Quitar el logo: la barra lateral vuelve al icono de la pestaña (si hay) o al generado. */
export const DELETE = withAuth(async (session) => {
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede cambiar la marca");
  }
  const branding = await getBranding(session.organizationId);
  await saveBranding(session.organizationId, { ...branding, logo: null });
  // Después de que la marca ya no lo referencia: un huérfano es inofensivo, una marca rota no.
  await quitarLogo(session.organizationId);
  return Response.json({ logo: null });
});

/** «Renombrar»: el nombre con el que se muestra el archivo en Ajustes. No cambia el archivo ni su dirección. */
export const PATCH = withAuth(async (session, req: Request) => {
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede cambiar la marca");
  }
  const body = z.object({ nombre: z.string().trim().min(1, "Escribe un nombre").max(120) }).safeParse(await req.json().catch(() => null));
  if (!body.success) return apiError(422, "invalid", body.error.issues[0]?.message ?? "Nombre no válido");
  const branding = await getBranding(session.organizationId);
  const actual = branding.logo;
  if (!actual) return apiError(404, "not_found", "No hay logo para renombrar");
  const logo = { ...actual, nombre: body.data.nombre };
  await saveBranding(session.organizationId, { ...branding, logo });
  return Response.json({ logo });
});
