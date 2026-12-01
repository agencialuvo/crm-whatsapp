import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { getEnv } from "@/lib/env";
import { resolveAgentPacing, type AgentPacing, type AgentPacingEnv } from "@/lib/agent/pacing";

/**
 * El ritmo de respuesta de un negocio (`agent_profile` + entorno, con `resolveAgentPacing`). Lo pide cada mensaje
 * entrante (para la espera de agrupación), así que se guarda en memoria 30 s por negocio: un cambio de ajustes tarda
 * como mucho eso en notarse. Nunca lanza: si la base falla, el entorno (el comportamiento de siempre).
 */

const TTL_MS = 30_000;

const globalForPacing = globalThis as unknown as {
  __agentPacing?: Map<string, { value: AgentPacing; expiresAt: number }>;
};

function cache(): Map<string, { value: AgentPacing; expiresAt: number }> {
  if (!globalForPacing.__agentPacing) globalForPacing.__agentPacing = new Map();
  return globalForPacing.__agentPacing;
}

/** Para las pruebas (y si algún día un guardado de ajustes quiere aplicarse al instante). */
export function clearAgentPacingCache(organizationId?: string): void {
  if (organizationId) cache().delete(organizationId);
  else cache().clear();
}

/**
 * Las tres variables del ritmo, del entorno ya validado (`getEnv`). Si el entorno completo no se puede validar (p. ej.
 * en una prueba sin todas las variables), se leen solo estas tres con los mismos valores por defecto: el ritmo nunca
 * tumba un turno.
 */
export function pacingEnv(): AgentPacingEnv {
  try {
    const env = getEnv();
    return {
      AGENT_COALESCE_MS: env.AGENT_COALESCE_MS,
      AGENT_PART_PAUSE_MS: env.AGENT_PART_PAUSE_MS,
      AGENT_TYPING_INDICATOR: env.AGENT_TYPING_INDICATOR,
    };
  } catch {
    const ms = (v: string | undefined, fallback: number, max = Number.MAX_SAFE_INTEGER) => {
      const n = Number(v);
      return v !== undefined && v.trim() !== "" && Number.isInteger(n) && n >= 0 ? Math.min(n, max) : fallback;
    };
    return {
      AGENT_COALESCE_MS: ms(process.env.AGENT_COALESCE_MS, 6000),
      AGENT_PART_PAUSE_MS: ms(process.env.AGENT_PART_PAUSE_MS, 0, 5000),
      AGENT_TYPING_INDICATOR: process.env.AGENT_TYPING_INDICATOR,
    };
  }
}

export async function loadAgentPacing(organizationId: string, now: number = Date.now()): Promise<AgentPacing> {
  const hit = cache().get(organizationId);
  if (hit && hit.expiresAt > now) return hit.value;
  const env = pacingEnv();
  try {
    const [profile] = await getDb()
      .select({
        replyCoalesceMs: schema.agentProfile.replyCoalesceMs,
        replyPartPauseMs: schema.agentProfile.replyPartPauseMs,
        typingIndicator: schema.agentProfile.typingIndicator,
      })
      .from(schema.agentProfile)
      .where(scoped(schema.agentProfile.organizationId, organizationId))
      .limit(1);
    const value = resolveAgentPacing(profile ?? null, env);
    cache().set(organizationId, { value, expiresAt: now + TTL_MS });
    return value;
  } catch (err) {
    console.error("[agente] no se pudo leer el ritmo del negocio; se usa el del entorno:", err);
    return resolveAgentPacing(null, env);
  }
}
