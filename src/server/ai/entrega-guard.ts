import type { MotivoCancelacion } from "@/lib/agent/vigencia";
import { isConversationSilenced } from "@/server/ai/ignored";
import { revalidarTurno } from "@/server/ai/turn-guard";

/**
 * A4 — Revalidación LIGERA en mitad de una entrega (entre las partes de una respuesta, o entre los medios de una
 * galería). Es `revalidarTurno` (conversación, interruptor del agente, ¿una persona contestó?) más el número
 * ignorado, que el turno solo mira al arrancar: si lo agregan mientras el agente habla, el siguiente mensaje ya no
 * sale. Nunca lanza: si una consulta falla, el turno se corta (mejor callar que hablar encima de una persona).
 *
 * Solo se invoca después de una pausa real o entre medios, así que el turno normal no paga nada de esto.
 */
export async function revalidarEntrega(input: {
  organizationId: string;
  conversationId: string;
  /** Hora del entrante que este turno contesta. */
  desde: Date;
}): Promise<{ ok: true } | { ok: false; motivo: MotivoCancelacion | "error_consulta" | "numero_ignorado" }> {
  const vigencia = await revalidarTurno(input);
  if (!vigencia.ok) return vigencia;
  try {
    if (await isConversationSilenced(input.organizationId, input.conversationId)) {
      return { ok: false, motivo: "numero_ignorado" };
    }
  } catch (err) {
    console.error(`[agente] no se pudo revisar el número ignorado de ${input.conversationId}; se corta la entrega:`, err);
    return { ok: false, motivo: "error_consulta" };
  }
  return { ok: true };
}
