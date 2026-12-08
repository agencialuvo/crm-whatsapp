import { apiError, withAuth } from "@/lib/api";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";
import { previewUnstampedSales } from "@/server/loyalty/preview";

export const dynamic = "force-dynamic";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Fidelización — diagnóstico de SOLO LECTURA: ventas ya cobradas que hoy cumplirían las reglas y no tienen sello.
 * No otorga sellos ni escribe nada. `?from=AAAA-MM-DD&to=AAAA-MM-DD` (días del negocio, inclusivos, ambos opcionales;
 * sin ellos, todo el historial). Es del dueño o administrador: expone montos de ventas.
 */
export const GET = withAuth(async (session, req: Request) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "loyalty");
  if (planBlocked) return planBlocked;
  const params = new URL(req.url).searchParams;
  const from = params.get("from") || null;
  const to = params.get("to") || null;
  for (const v of [from, to]) {
    if (v && !ISO_DATE.test(v)) return apiError(422, "bad_range", "Las fechas van como AAAA-MM-DD.");
  }
  if (from && to && from > to) return apiError(422, "bad_range", "La fecha inicial no puede ser posterior a la final.");
  try {
    return Response.json(await previewUnstampedSales(session.organizationId, { from, to }));
  } catch (err) {
    return salonErrorResponse(err);
  }
});
