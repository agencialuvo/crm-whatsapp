import { parseBody, withAuth } from "@/lib/api";
import { categoryColorInputSchema } from "@/lib/salon/schemas";
import { listCategoryColors, setCategoryColor } from "@/server/business/category-colors";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

/** Módulo SALON — color de cada categoría de servicio en la agenda. Solo dueño/administrador. */
export const GET = withAuth(async (session) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "salon");
  if (planBlocked) return planBlocked;
  return Response.json({ categories: await listCategoryColors(session.organizationId) });
});

export const PUT = withAuth(async (session, req: Request) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "salon");
  if (planBlocked) return planBlocked;
  const body = await parseBody(req, categoryColorInputSchema);
  if (!body.ok) return body.response;
  try {
    await setCategoryColor(session.organizationId, body.data);
    return Response.json({ categories: await listCategoryColors(session.organizationId) });
  } catch (err) {
    return salonErrorResponse(err);
  }
});
