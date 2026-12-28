import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { estadoIaDe, mensajeDeEstado } from "@/lib/ai/provider";
import { agentPacingSchema } from "@/lib/agent/pacing";
import { AGENT_PROFILE_LIMITS as LIMITS } from "@/lib/agent/profile-limits";
import { getAgentPacingSettings, updateAgentProfile } from "@/server/ai/agent-profile";

export const dynamic = "force-dynamic";

export const GET = withAuth(async (session) => {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.agentProfile)
    .where(scoped(schema.agentProfile.organizationId, session.organizationId))
    .limit(1);
  const p = rows[0];
  if (!p) return apiError(404, "not_found", "Perfil del agente no encontrado");
  const estado = await estadoIaDe(session.organizationId);
  const ritmo = await getAgentPacingSettings(session.organizationId);
  return Response.json({
    profile: {
      enabled: p.enabled,
      name: p.name,
      tone: p.tone,
      instructions: p.instructions,
      escalationRules: p.escalationRules,
      greeting: p.greeting,
    },
    // Ritmo de respuesta: lo guardado (`null` = por defecto) y lo que vale por defecto hoy (del entorno).
    pacing: ritmo?.pacing ?? { replyCoalesceMs: null, replyPartPauseMs: null, typingIndicator: null },
    pacingDefaults: ritmo?.pacingDefaults ?? null,
    aiConfigured: estado.activa,
    // Por qué no (sin configurar, llave rechazada, sin saldo): la pantalla
    // Agente lo dice con el enlace a Ajustes → IA.
    aiMensaje: mensajeDeEstado(estado),
  });
});

/**
 * Lo que no viene no cambia. Ritmo (`agentPacingSchema`): `null` vuelve al valor por defecto del entorno; fuera de
 * rango o con decimales → 422 sin guardar nada.
 */
const putSchema = z
  .object({
    enabled: z.boolean().optional(),
    name: z.string().trim().min(1).max(LIMITS.name).optional(),
    tone: z.string().max(LIMITS.tone).nullable().optional(),
    instructions: z.string().max(LIMITS.instructions).nullable().optional(),
    escalationRules: z.string().max(LIMITS.escalationRules).nullable().optional(),
    greeting: z.string().max(LIMITS.greeting).nullable().optional(),
  })
  .merge(agentPacingSchema);

export const PUT = withAuth(async (session, req: Request) => {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo el dueño o un administrador puede hacer esto");
  }
  const body = await parseBody(req, putSchema);
  if (!body.ok) return body.response;

  const ok = await updateAgentProfile(session.organizationId, body.data);
  if (!ok) return apiError(404, "not_found", "Perfil no encontrado");
  return Response.json({ ok: true });
});
