import { apiError, parseBody, withAuth } from "@/lib/api";
import { businessPagePatchSchema } from "@/lib/business-page";
import { BusinessPageError, deleteBusinessPage, getBusinessPage, saveBusinessPage } from "@/server/business-page/page";
import { eventTypesGate } from "@/server/agenda/event-types-http";

export const dynamic = "force-dynamic";

function errorResponse(err: unknown): Response {
  if (!(err instanceof BusinessPageError)) throw err;
  return apiError(err.code === "slug_taken" ? 409 : 422, err.code === "invalid" ? "invalid_body" : err.code, err.message, err.field ? { field: err.field } : undefined);
}

/** Página de negocio — la configuración de la organización (mismas puertas que los enlaces de reserva: agenda, plan, dueño/admin). */
export const GET = withAuth(async (session) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  return Response.json(await getBusinessPage(session.organizationId));
});

export const PUT = withAuth(async (session, req: Request) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  const body = await parseBody(req, businessPagePatchSchema);
  if (!body.ok) return body.response;
  try {
    return Response.json(await saveBusinessPage(session.organizationId, body.data));
  } catch (err) {
    return errorResponse(err);
  }
});

/** Borrar la página: su enlace público deja de funcionar y la configuración vuelve a «Sin crear». Los eventos no se tocan. */
export const DELETE = withAuth(async (session) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  await deleteBusinessPage(session.organizationId);
  return Response.json({ ok: true });
});
