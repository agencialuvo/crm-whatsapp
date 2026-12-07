import { apiError } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import type { SessionContext } from "@/lib/auth/session";
import { analysisDisabledResponse, analysisEnabled } from "./flag";

/**
 * 049 — La puerta de TODAS las rutas del análisis: apagado (sin la bandera) → 404; y solo dueño o administrador
 * (`canConfigure`): el informe resume cómo atiende el equipo y las propuestas cambian lo que sabe el agente.
 * `null` = pasa.
 */
export function puertaAnalisis(session: SessionContext): Response | null {
  if (!analysisEnabled()) return analysisDisabledResponse();
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el dueño o un administrador puede analizar las conversaciones");
  }
  return null;
}
