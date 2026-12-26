import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { daysOffDeleteSchema, daysOffPostSchema } from "@/lib/agenda/days-off";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { bookingErrorResponse } from "@/server/agenda/http";
import { addDaysOff, listDaysOff, removeDaysOff } from "@/server/agenda/days-off";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

/** Días libres y feriados que vienen (negocio o un profesional), juntados por rango. */
export const GET = withAuth(async (session) => {
  if (!agendaEnabled()) return agendaDisabledResponse();
  const planBlocked = await moduleGate(session.organizationId, "agenda");
  if (planBlocked) return planBlocked;
  return Response.json(await listDaysOff(session.organizationId));
});

/** Cierra uno o varios días (hasta 60 seguidos). Solo quien configura el negocio. */
export const POST = withAuth(async (session, req: Request) => {
  if (!agendaEnabled()) return agendaDisabledResponse();
  const planBlocked = await moduleGate(session.organizationId, "agenda");
  if (planBlocked) return planBlocked;
  if (!canConfigure(session.role)) return apiError(403, "forbidden", "Solo el dueño o un administrador puede cerrar días");
  const body = await parseBody(req, daysOffPostSchema);
  if (!body.ok) return body.response;
  try {
    const result = await addDaysOff({ organizationId: session.organizationId, ...body.data });
    return Response.json(result, { status: 201 });
  } catch (err) {
    return bookingErrorResponse(err);
  }
});

/** Reabre los días indicados (los ids de un rango). */
export const DELETE = withAuth(async (session, req: Request) => {
  if (!agendaEnabled()) return agendaDisabledResponse();
  const planBlocked = await moduleGate(session.organizationId, "agenda");
  if (planBlocked) return planBlocked;
  if (!canConfigure(session.role)) return apiError(403, "forbidden", "Solo el dueño o un administrador puede reabrir días");
  const body = await parseBody(req, daysOffDeleteSchema);
  if (!body.ok) return body.response;
  try {
    const removed = await removeDaysOff(session.organizationId, body.data.ids);
    return Response.json({ removed });
  } catch (err) {
    return bookingErrorResponse(err);
  }
});
