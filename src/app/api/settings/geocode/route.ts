import { z } from "zod";
import { apiError, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

/**
 * Dirección legible de unas coordenadas («Detectar mi ubicación» en Ajustes → Perfil). Geocodificación inversa de
 * OpenStreetMap (Nominatim): sin llave que exponer, host FIJO (no hay SSRF: nada del cliente decide a dónde se llama) y
 * es un extra que NUNCA rompe nada: ante cualquier fallo o demora responde `{ address: null }` y la persona escribe la
 * dirección a mano. Solo viajan las coordenadas que ella misma pidió resolver, sin datos del negocio.
 */
export const GET = withAuth(async (session, req: Request) => {
  if (!canConfigure(session.role)) return apiError(403, "forbidden", "Solo el dueño o un administrador puede hacer esto");
  const url = new URL(req.url);
  const q = querySchema.safeParse({ lat: url.searchParams.get("lat"), lng: url.searchParams.get("lng") });
  if (!q.success) return apiError(422, "invalid_coordinates", "Coordenadas inválidas");

  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=es&lat=${q.data.lat}&lon=${q.data.lng}`,
      { headers: { "user-agent": "lia-crm-reverse-geocoder" }, signal: AbortSignal.timeout(4000), cache: "no-store" }
    );
    if (!res.ok) return Response.json({ address: null });
    const data = (await res.json()) as { display_name?: unknown };
    const address = typeof data.display_name === "string" ? data.display_name.trim().slice(0, 200) : "";
    return Response.json({ address: address || null });
  } catch {
    return Response.json({ address: null });
  }
});
