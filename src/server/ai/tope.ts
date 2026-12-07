import { and, count, eq, gte } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { getEnv } from "@/lib/env";
import { superaTopeHorario, TOPE_HORARIO_VENTANA_MS } from "@/lib/agent/barrido";

/**
 * D5 — Tope de mensajes de la IA por conversación y hora (`AGENT_MAX_REPLIES_PER_HOUR`, 0 = sin tope). Frena un bucle
 * entre bots o un cliente que escribe sin parar: con el tope alcanzado el turno ni llama al modelo ni cobra, y el
 * mensaje sigue en la Bandeja para una persona. Cuenta mensajes (una respuesta partida son varios).
 *
 * Es control de costo, no de seguridad: si la consulta falla, deja pasar (callar por no poder contar sería peor).
 */
/** Un entero ≥ 0 del entorno crudo, o el valor por defecto. */
function enteroDelEntorno(nombre: string, porDefecto: number): number {
  const n = Number(process.env[nombre]);
  return process.env[nombre] !== undefined && process.env[nombre] !== "" && Number.isInteger(n) && n >= 0 ? n : porDefecto;
}

/**
 * Los topes de costo del agente, del entorno ya validado. Si el entorno completo no se puede validar (p. ej. en una
 * prueba sin todas las variables), los lee crudos con sus valores por defecto: el control de costo nunca tumba el turno.
 */
export function topesDeCosto(): { maxTokens: number; maxRespuestasPorHora: number } {
  try {
    const e = getEnv();
    return { maxTokens: e.AGENT_MAX_TOKENS, maxRespuestasPorHora: e.AGENT_MAX_REPLIES_PER_HOUR };
  } catch {
    return {
      maxTokens: enteroDelEntorno("AGENT_MAX_TOKENS", 800),
      maxRespuestasPorHora: enteroDelEntorno("AGENT_MAX_REPLIES_PER_HOUR", 30),
    };
  }
}

export async function topeHorarioSuperado(organizationId: string, conversationId: string, now = new Date()): Promise<boolean> {
  const tope = topesDeCosto().maxRespuestasPorHora;
  if (tope <= 0) return false;
  try {
    const [fila] = await getDb()
      .select({ n: count() })
      .from(schema.message)
      .where(
        scoped(
          schema.message.organizationId,
          organizationId,
          and(
            eq(schema.message.conversationId, conversationId),
            eq(schema.message.direction, "out"),
            eq(schema.message.origin, "ai"),
            gte(schema.message.createdAt, new Date(now.getTime() - TOPE_HORARIO_VENTANA_MS))
          )
        )
      );
    return superaTopeHorario(Number(fila?.n ?? 0), tope);
  } catch (err) {
    console.error(`[agente] no se pudo contar los mensajes de la última hora de ${conversationId}:`, err);
    return false;
  }
}
