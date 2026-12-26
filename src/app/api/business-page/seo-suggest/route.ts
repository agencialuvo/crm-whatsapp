import { withAuth } from "@/lib/api";
import { eventTypesGate } from "@/server/agenda/event-types-http";
import { suggestSeo } from "@/server/business-page/seo-ai";

export const dynamic = "force-dynamic";

/**
 * Sugerencia de SEO con IA — solo PROPONE (no guarda nada). Mismas puertas que el resto de la Página de negocio
 * (agenda, plan, dueño/admin). Sin IA configurada o sin datos responde 200 con `ok: false` y un motivo legible.
 */
export const POST = withAuth(async (session) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  return Response.json(await suggestSeo(session.organizationId));
});
