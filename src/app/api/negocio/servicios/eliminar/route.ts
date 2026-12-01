import { parseBody, withAuth } from "@/lib/api";
import { catalogBulkDeleteSchema } from "@/lib/salon/schemas";
import { removeCatalogItems } from "@/server/business/catalog";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

/**
 * Eliminar varios servicios a la vez (0104). Los que no tienen historial se borran; los que ya tienen
 * ventas o citas se ARCHIVAN (se conserva el historial de Caja; se muestran como «Servicio sin nombre»).
 * Responde cuántos fueron de cada tipo (`deleted`, `archived`, `missing`).
 */
export const POST = withAuth(async (session, req: Request) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "salon");
  if (planBlocked) return planBlocked;
  const body = await parseBody(req, catalogBulkDeleteSchema);
  if (!body.ok) return body.response;
  try {
    return Response.json(await removeCatalogItems(session.organizationId, "service", body.data.ids));
  } catch (err) {
    return salonErrorResponse(err);
  }
});
