import { withAuth } from "@/lib/api";
import { automationGate } from "@/server/automation/http";
import { cargarOpciones } from "@/server/segments/vista-previa";

export const dynamic = "force-dynamic";

/** Segmentos — lo que llena los desplegables (servicios, ofertas, anuncios, campañas). Solo lectura. */
export const GET = withAuth(async (session) => {
  const denied = automationGate(session);
  if (denied) return denied;
  return Response.json(await cargarOpciones(session.organizationId));
});
