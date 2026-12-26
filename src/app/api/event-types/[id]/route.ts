import { apiError, parseBody, withAuth } from "@/lib/api";
import { eventTypePatchSchema } from "@/lib/event-types";
import { deleteEventType, getEventType, updateEventType } from "@/server/agenda/event-types";
import { eventTypeErrorResponse, eventTypesGate } from "@/server/agenda/event-types-http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = withAuth(async (session, _req: Request, { params }: Ctx) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  const { id } = await params;
  const eventType = await getEventType(session.organizationId, id);
  return eventType ? Response.json({ eventType }) : apiError(404, "not_found", "Ese evento no existe.");
});

export const PATCH = withAuth(async (session, req: Request, { params }: Ctx) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  const { id } = await params;
  const body = await parseBody(req, eventTypePatchSchema);
  if (!body.ok) return body.response;
  try {
    return Response.json({ eventType: await updateEventType(session.organizationId, id, body.data) });
  } catch (err) {
    return eventTypeErrorResponse(err);
  }
});

/** Borrar no toca las citas ya reservadas: quedan sin tipo de evento. */
export const DELETE = withAuth(async (session, _req: Request, { params }: Ctx) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  const { id } = await params;
  return (await deleteEventType(session.organizationId, id))
    ? Response.json({ ok: true })
    : apiError(404, "not_found", "Ese evento no existe.");
});
