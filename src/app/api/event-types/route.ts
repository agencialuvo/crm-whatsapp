import { parseBody, withAuth } from "@/lib/api";
import { eventTypeCreateSchema } from "@/lib/event-types";
import { createEventType, listEventRefs, listEventTypes } from "@/server/agenda/event-types";
import { eventTypeErrorResponse, eventTypesGate } from "@/server/agenda/event-types-http";

export const dynamic = "force-dynamic";

/** Enlaces de reserva — los tipos de evento de la organización (más las personas y servicios que se pueden elegir). */
export const GET = withAuth(async (session) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  const [eventTypes, refs] = await Promise.all([listEventTypes(session.organizationId), listEventRefs(session.organizationId)]);
  return Response.json({ eventTypes, ...refs });
});

export const POST = withAuth(async (session, req: Request) => {
  const denied = await eventTypesGate(session);
  if (denied) return denied;
  const body = await parseBody(req, eventTypeCreateSchema);
  if (!body.ok) return body.response;
  try {
    return Response.json({ eventType: await createEventType(session.organizationId, body.data) }, { status: 201 });
  } catch (err) {
    return eventTypeErrorResponse(err);
  }
});
