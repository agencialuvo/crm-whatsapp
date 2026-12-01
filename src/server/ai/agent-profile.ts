import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { resolveAgentPacing, type AgentPacing, type AgentPacingInput } from "@/lib/agent/pacing";
import { clearAgentPacingCache, pacingEnv } from "@/server/ai/pacing";

/**
 * Perfil del agente (Ajustes → Agente): lectura del ritmo y el ÚNICO guardado desde la pantalla. La ruta
 * `/api/agent/profile` queda delgada (sesión, permisos y validación) y esto se prueba contra Postgres sin sesión.
 */

/** Lo guardado: `null` = usa el valor por defecto del entorno. */
export type StoredAgentPacing = {
  replyCoalesceMs: number | null;
  replyPartPauseMs: number | null;
  typingIndicator: boolean | null;
};

export const PACING_FIELDS = ["replyCoalesceMs", "replyPartPauseMs", "typingIndicator"] as const;

/** Los campos del perfil que la pantalla puede cambiar (los de comportamiento y los del ritmo). */
export type AgentProfilePatch = {
  enabled?: boolean;
  name?: string;
  tone?: string | null;
  instructions?: string | null;
  escalationRules?: string | null;
  greeting?: string | null;
} & AgentPacingInput;

/**
 * El ritmo de un negocio para la pantalla: lo que guardó (`pacing`, con `null` = por defecto) y lo que vale por
 * defecto hoy (`pacingDefaults`, del entorno: 6 s, 0 s y sin «escribiendo…» si nadie cambió las variables).
 * `null` si el negocio no tiene perfil.
 */
export async function getAgentPacingSettings(
  organizationId: string
): Promise<{ pacing: StoredAgentPacing; pacingDefaults: AgentPacing } | null> {
  const [p] = await getDb()
    .select({
      replyCoalesceMs: schema.agentProfile.replyCoalesceMs,
      replyPartPauseMs: schema.agentProfile.replyPartPauseMs,
      typingIndicator: schema.agentProfile.typingIndicator,
    })
    .from(schema.agentProfile)
    .where(scoped(schema.agentProfile.organizationId, organizationId))
    .limit(1);
  if (!p) return null;
  return {
    pacing: {
      replyCoalesceMs: p.replyCoalesceMs ?? null,
      replyPartPauseMs: p.replyPartPauseMs ?? null,
      typingIndicator: p.typingIndicator ?? null,
    },
    pacingDefaults: resolveAgentPacing(null, pacingEnv()),
  };
}

/** ¿El cambio toca el ritmo? (un campo presente, aunque sea `null` para volver al valor por defecto). */
export function touchesPacing(patch: AgentProfilePatch): boolean {
  return PACING_FIELDS.some((f) => patch[f] !== undefined);
}

/**
 * Guarda los campos que vienen (los ausentes no cambian; `null` en un campo de ritmo = volver al valor por defecto).
 * Devuelve `false` si el negocio no tiene perfil. La base protege los rangos del ritmo con sus `check`.
 *
 * Si el cambio toca el ritmo, se limpia la caché de `loadAgentPacing` de ESTE negocio: la nueva espera de agrupación
 * vale desde el siguiente mensaje que entre, no hasta 30 s después. Supuesto: una sola instancia (el monolito).
 * Con varias réplicas, cada una tiene su caché y las demás tardan como mucho esos 30 s en notarlo.
 */
export async function updateAgentProfile(organizationId: string, patch: AgentProfilePatch): Promise<boolean> {
  const updated = await getDb()
    .update(schema.agentProfile)
    .set({ ...patch, updatedAt: new Date() })
    .where(scoped(schema.agentProfile.organizationId, organizationId))
    .returning({ id: schema.agentProfile.id });
  if (!updated[0]) return false;
  if (touchesPacing(patch)) clearAgentPacingCache(organizationId);
  return true;
}
