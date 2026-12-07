import { eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

/**
 * A5 — Marca el último entrante que el agente dio por ATENDIDO (contestó, o decidió callar). Lo escribe el turno al
 * cerrar y el barrido al callar por un número ignorado; el barrido no vuelve a tomar un entrante marcado. Nunca lanza.
 */
export async function marcarEntranteAtendido(
  organizationId: string,
  conversationId: string,
  inboundId: string
): Promise<void> {
  try {
    await getDb()
      .update(schema.conversation)
      .set({ aiAttendedInboundId: inboundId })
      .where(scoped(schema.conversation.organizationId, organizationId, eq(schema.conversation.id, conversationId)));
  } catch (err) {
    // Sin marca el barrido podría repetir un turno; el tope de intentos y la edad máxima lo acotan.
    console.error(`[agente] no se pudo marcar el entrante atendido de ${conversationId}:`, err);
  }
}
