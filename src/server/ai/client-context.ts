import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { buildFichaCliente } from "@/lib/agent/ficha";
import { citasParaContexto } from "@/server/agenda/context";

/**
 * B1 — Carga la «ficha del cliente» (`buildFichaCliente`) de UN contacto: nombre, etapa del lead, notas, baja y,
 * con la agenda activa, sus citas. Todo por `scoped()`.
 *
 * Es contexto, no condición: NUNCA lanza. Si la base o la agenda fallan devuelve `null` y el turno sigue sin ficha
 * (callar al cliente por no poder leer sus notas sería peor). Una sola consulta con `leftJoin` (un contacto sin lead
 * o sin etapa sigue teniendo ficha) y, solo con `agenda`, la lectura de citas que ya usa `/api/bot/context`.
 */
export async function loadFichaCliente(
  organizationId: string,
  contactId: string,
  opts: { agenda: boolean; now?: Date }
): Promise<string | null> {
  try {
    const [fila] = await getDb()
      .select({
        name: schema.contact.name,
        notes: schema.contact.notes,
        optedOutAt: schema.contact.optedOutAt,
        stage: schema.pipelineStage.name,
      })
      .from(schema.contact)
      .leftJoin(
        schema.lead,
        and(eq(schema.lead.contactId, schema.contact.id), eq(schema.lead.organizationId, schema.contact.organizationId))
      )
      .leftJoin(
        schema.pipelineStage,
        and(
          eq(schema.pipelineStage.id, schema.lead.stageId),
          eq(schema.pipelineStage.organizationId, schema.contact.organizationId)
        )
      )
      .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, contactId)))
      .limit(1);
    if (!fila) return null;
    const citas = opts.agenda ? await citasParaContexto(organizationId, contactId, opts.now) : null;
    return buildFichaCliente({
      name: fila.name,
      stage: fila.stage,
      notes: fila.notes,
      optedOut: !!fila.optedOutAt,
      citas,
    });
  } catch (err) {
    console.error(`[agente] no se pudo armar la ficha del cliente de ${contactId}:`, err);
    return null;
  }
}
