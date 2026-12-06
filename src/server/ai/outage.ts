import { and, eq, gt, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { notify } from "@/server/notifications/service";
import { publish } from "@/server/events/bus";

/**
 * A1 — El aviso AGREGADO cuando el proveedor de IA no respondió y se agotaron los reintentos.
 *
 * En vez de una notificación por conversación, el equipo ve UNA («N conversaciones pasaron a atención humana»)
 * que se va actualizando mientras siga sin leer. El estado vive en la base (no en memoria): sobrevive a reinicios
 * y no depende de qué réplica atendió el turno. Nunca lanza: un aviso no puede tumbar el turno.
 */

const LINK = "/ajustes/ia";
const VENTANA_MS = 60 * 60 * 1000;

function mensaje(n: number): string {
  const conv = n === 1 ? "1 conversación pasó" : `${n} conversaciones pasaron`;
  return `${conv} a atención humana porque el proveedor de IA no respondió. Revisa tu conexión en Ajustes → IA.`;
}

export async function avisarAgenteSinRespuesta(organizationId: string): Promise<void> {
  try {
    const db = getDb();
    const desde = new Date(Date.now() - VENTANA_MS);
    const [fila] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.conversation)
      .where(
        scoped(
          schema.conversation.organizationId,
          organizationId,
          eq(schema.conversation.handoffReason, "error"),
          eq(schema.conversation.isTest, false),
          gt(schema.conversation.handoffAt, desde)
        )
      );
    const total = Math.max(fila?.n ?? 0, 1);
    const n = schema.notifications;
    const [previo] = await db
      .select({ id: n.id })
      .from(n)
      .where(scoped(n.organizationId, organizationId, and(eq(n.link, LINK), eq(n.category, "sistema"), eq(n.isRead, false))))
      .limit(1);
    if (previo) {
      await db
        .update(n)
        .set({ message: mensaje(total).slice(0, 400) })
        .where(scoped(n.organizationId, organizationId, eq(n.id, previo.id)));
      publish(organizationId, { type: "notification.new", data: { notificationId: previo.id } });
      return;
    }
    await notify(organizationId, {
      title: "El agente de IA no pudo responder",
      message: mensaje(total),
      category: "sistema",
      link: LINK,
    });
  } catch (err) {
    console.warn(`[agente] no pude registrar el aviso de caída del proveedor: ${err}`);
  }
}
