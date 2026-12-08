import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  AUTOMATIZACION_ATRASO_MAX_MS,
  AUTOMATIZACION_VENTANA_MS,
  decidirEsperaPorAutomatizacion,
  type DecisionEspera,
} from "@/lib/agent/prioridad-automatizacion";

/**
 * Prioridad de las automatizaciones sobre el turno del agente (regla pura: `src/lib/agent/prioridad-automatizacion.ts`).
 *
 * Mira la cola de automatizaciones del contacto de la conversación: tareas pendientes o en proceso que tocan ya.
 * Nunca lanza: si la consulta falla, el agente actúa como siempre (callar sería peor que llegar tarde o a la par).
 */
export async function esperaPorAutomatizacion(
  conversationId: string,
  esperado: number,
  now: Date = new Date()
): Promise<DecisionEspera> {
  try {
    const db = getDb();
    const [conv] = await db
      .select({
        organizationId: schema.conversation.organizationId,
        contactId: schema.conversation.contactId,
        isTest: schema.conversation.isTest,
      })
      .from(schema.conversation)
      .where(eq(schema.conversation.id, conversationId))
      .limit(1);
    // El Laboratorio no corre automatizaciones: nunca espera.
    if (!conv || conv.isTest) return { esperar: false };

    const q = schema.automationQueue;
    const filas = await db
      .select({ scheduledFor: q.scheduledFor })
      .from(q)
      .where(
        scoped(
          q.organizationId,
          conv.organizationId,
          and(
            eq(q.contactId, conv.contactId),
            inArray(q.status, ["pending", "processing"]),
            lte(q.scheduledFor, new Date(now.getTime() + AUTOMATIZACION_VENTANA_MS)),
            gte(q.scheduledFor, new Date(now.getTime() - AUTOMATIZACION_ATRASO_MAX_MS))
          )
        )
      )
      .limit(5);
    return decidirEsperaPorAutomatizacion({ pendientes: filas, now, esperado });
  } catch (err) {
    console.error(`[agente] no se pudo revisar la cola de automatizaciones de ${conversationId}:`, err);
    return { esperar: false };
  }
}
