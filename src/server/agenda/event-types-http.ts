import { apiError } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import type { SessionContext } from "@/lib/auth/session";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { EventTypeError } from "@/server/agenda/event-types";
import { moduleGate } from "@/server/business/saas-guard";

/**
 * Enlaces de reserva — la puerta de las rutas del NEGOCIO: sin la bandera `AGENDA` no existen (404), solo dueño o
 * administrador (403) y el plan debe incluir la agenda.
 */
export async function eventTypesGate(session: SessionContext): Promise<Response | null> {
  if (!agendaEnabled()) return agendaDisabledResponse();
  if (!canConfigure(session.role)) return apiError(403, "forbidden", "Solo el dueño o un administrador gestiona los enlaces de reserva.");
  return moduleGate(session.organizationId, "agenda");
}

export function eventTypeErrorResponse(err: unknown): Response {
  if (!(err instanceof EventTypeError)) throw err;
  const status = err.code === "not_found" ? 404 : err.code === "slug_taken" ? 409 : 422;
  return apiError(status, err.code === "invalid" ? "invalid_body" : err.code, err.message, err.field ? { field: err.field } : undefined);
}
