import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { respuestaDeBoton, VENTANA_RESPUESTA_DIAS, type RespuestaBoton } from "@/lib/segments/botones";
import { automationsEnabled } from "@/server/automation/flag";

const rec = schema.segmentCampaignRecipient;

/**
 * Segmentos — la respuesta a la plantilla de seguimiento con 2 botones («Sí, agendar» / «No por ahora»).
 *
 * La ingesta la llama tras guardar el mensaje. Si lo que entró NO vino de un botón, o el contacto no recibió una campaña
 * en los últimos `VENTANA_RESPUESTA_DIAS` días, no hace nada (una consulta indexada). Solo registra:
 *  - «Sí, agendar»: queda anotado; la conversación sigue su camino normal (el mensaje ya entró a la bandeja, abrió la
 *    ventana de 24 h y el agente de IA, si está encendido, ofrece los horarios con la agenda real). No se duplica nada.
 *  - «No por ahora»: queda anotado y la persona no recibe otra campaña por `SILENCIO_TRAS_NO_DIAS` días (lo aplica
 *    `decidirEnvio`). NO es una baja: no toca `opted_out_at`.
 *
 * Cuenta una sola vez por campaña (el primer botón tocado; tocar el otro después no lo cambia) y solo a la campaña MÁS
 * reciente a la que se le escribió y que aún no tiene respuesta. Nunca lanza: el mensaje del cliente ya entró.
 */

export type RespuestaCampanaDeps = {
  enabled(): boolean;
  /** Anota la respuesta en el destinatario más reciente sin respuesta. Devuelve su campaña, o null si no había. */
  registrar(input: { organizationId: string; contactId: string; respuesta: RespuestaBoton; ahora: Date }): Promise<{ campaignId: string } | null>;
  now(): Date;
};

export const dbRespuestaCampanaDeps: RespuestaCampanaDeps = {
  enabled: automationsEnabled,
  now: () => new Date(),
  async registrar({ organizationId, contactId, respuesta, ahora }) {
    const db = getDb();
    const desde = new Date(ahora.getTime() - VENTANA_RESPUESTA_DIAS * 86_400_000);
    const [ultimo] = await db
      .select({ id: rec.id, campaignId: rec.campaignId })
      .from(rec)
      .where(
        scoped(
          rec.organizationId,
          organizationId,
          eq(rec.contactId, contactId),
          sql`${rec.status} in ('enviado','convertido')`,
          isNull(rec.response),
          gt(rec.resolvedAt, desde)
        )
      )
      .orderBy(desc(rec.resolvedAt))
      .limit(1);
    if (!ultimo) return null;
    // Condicional: dos mensajes a la vez (doble toque) no la cuentan dos veces.
    const [hecho] = await db
      .update(rec)
      .set({ response: respuesta, respondedAt: ahora })
      .where(and(eq(rec.organizationId, organizationId), eq(rec.id, ultimo.id), isNull(rec.response)))
      .returning({ campaignId: rec.campaignId });
    return hecho ? { campaignId: hecho.campaignId } : null;
  },
};

/** Devuelve la respuesta registrada (`si`/`no`) o null si no correspondía. Nunca lanza. */
export async function onInboundCampaignReply(
  event: { organizationId: string; contactId: string; text: string | null; buttonId?: string | null },
  deps: RespuestaCampanaDeps = dbRespuestaCampanaDeps
): Promise<RespuestaBoton | null> {
  try {
    if (!deps.enabled()) return null;
    const respuesta = respuestaDeBoton({ buttonId: event.buttonId, text: event.text });
    if (!respuesta) return null;
    const hecho = await deps.registrar({ organizationId: event.organizationId, contactId: event.contactId, respuesta, ahora: deps.now() });
    return hecho ? respuesta : null;
  } catch (err) {
    console.error("[campañas] no se pudo registrar la respuesta al botón:", err);
    return null;
  }
}
