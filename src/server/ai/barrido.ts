import { and, asc, eq, gte, isNull, lte, ne, notExists, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import {
  BARRIDO_ANTIGUEDAD_MAX_MS,
  BARRIDO_INTERVALO_MS,
  BARRIDO_TOPE_POR_PASADA,
  motivoNoPendiente,
} from "@/lib/agent/barrido";
import { isAiConfiguredFor } from "@/lib/ai/provider";
import { ORIGEN_AUTOMATICO } from "@/lib/agent/persona";
import { windowMsFor } from "@/server/channels/capabilities";
import { despachoActivo } from "@/server/brains/config";
import { isConversationSilenced } from "@/server/ai/ignored";
import { loadAgentPacing } from "@/server/ai/pacing";
import { marcarEntranteAtendido } from "@/server/ai/atendido";
import { scheduleAgentTurn, turnoEnCurso } from "@/server/ai/pipeline";

/**
 * A5 — Barrido durable de turnos pendientes.
 *
 * El turno del agente se agenda en memoria (`scheduleAgentTurn`): un reinicio o un despliegue entre el mensaje del
 * cliente y su turno lo pierde y el cliente se queda sin respuesta. Este barrido, cada minuto, busca las
 * conversaciones cuyo último entrante sigue sin contestar y vuelve a agendar su turno POR EL MISMO CAMINO del
 * coalesce (serialización por conversación, reintentos de A1, revalidación, cobro idempotente).
 *
 * Es del núcleo (corre siempre) salvo con un cerebro externo: ese camino ya es durable (`dispatch`).
 * Protecciones: solo entrantes de entre «agrupado + 2 min» y 2 h; nunca con un turno en curso; nunca si ya hay un
 * saliente de persona o de la IA (una automatización no cuenta, como en A3); nunca un entrante ya atendido
 * (`conversation.ai_attended_inbound_id`); a lo más 20 por pasada y 3 veces el mismo entrante. Lo más viejo de 2 h se
 * deja a las personas: sin traspaso ni aviso.
 */

type Estado = { timer: NodeJS.Timeout | null; running: boolean; intentos: Map<string, number> };
const g = globalThis as unknown as { __voceroAgentSweeper?: Estado };
const estado = (): Estado => (g.__voceroAgentSweeper ??= { timer: null, running: false, intentos: new Map() });

const INTENTOS_MAX_CLAVES = 2000;

type Candidata = {
  id: string;
  organizationId: string;
  channel: (typeof schema.conversation.$inferSelect)["channel"];
  isTest: boolean;
  aiEnabled: boolean;
  handoffAt: Date | null;
  lastInboundAt: Date | null;
  attendedInboundId: string | null;
  lastInboundId: string | null;
};

/**
 * Candidatas: IA encendida, sin traspaso, agente activo, entrante de las últimas 2 h y NINGÚN saliente posterior que
 * cuente como respuesta. Lo más viejo primero. Es un barrido entre organizaciones (como los demás temporizadores):
 * cada fila lleva su `organization_id` y todo lo que se hace después con ella pasa por `scoped()`.
 */
export async function candidatasDelBarrido(now: Date, limite: number): Promise<Candidata[]> {
  const c = schema.conversation;
  const m = schema.message;
  const respuesta = getDb()
    .select({ one: sql`1` })
    .from(m)
    .where(
      and(
        eq(m.organizationId, c.organizationId),
        eq(m.conversationId, c.id),
        eq(m.direction, "out"),
        ne(m.status, "failed"),
        // A3 — Una automatización no es una respuesta.
        ne(m.origin, ORIGEN_AUTOMATICO),
        sql`${m.createdAt} > ${c.lastInboundAt}`
      )
    );
  // El último entrante de la conversación (el que el agente tendría que contestar).
  const ultimoEntrante = sql<string | null>`(select ${m.id} from ${m} where ${m.organizationId} = ${c.organizationId} and ${m.conversationId} = ${c.id} and ${m.direction} = 'in' order by ${m.createdAt} desc limit 1)`;
  return getDb()
    .select({
      id: c.id,
      organizationId: c.organizationId,
      channel: c.channel,
      isTest: c.isTest,
      aiEnabled: c.aiEnabled,
      handoffAt: c.handoffAt,
      lastInboundAt: c.lastInboundAt,
      attendedInboundId: c.aiAttendedInboundId,
      lastInboundId: ultimoEntrante,
    })
    .from(c)
    .innerJoin(
      schema.agentProfile,
      and(eq(schema.agentProfile.organizationId, c.organizationId), eq(schema.agentProfile.enabled, true))
    )
    .where(
      and(
        eq(c.isTest, false),
        eq(c.aiEnabled, true),
        isNull(c.handoffAt),
        gte(c.lastInboundAt, new Date(now.getTime() - BARRIDO_ANTIGUEDAD_MAX_MS)),
        lte(c.lastInboundAt, now),
        notExists(respuesta),
        // Un entrante que el agente ya dio por atendido (contestó o decidió callar) no es candidato. Sin esto, las
        // conversaciones calladas —que no tienen saliente— llenarían la página (LIMIT) en cada pasada durante 2 h y
        // taparían a las pendientes más nuevas. `is distinct from` trata el NULL (nunca atendida) como «distinto».
        sql`${c.aiAttendedInboundId} is distinct from ${ultimoEntrante}`
      )
    )
    .orderBy(asc(c.lastInboundAt))
    .limit(limite);
}

/** Una pasada. Nunca lanza. Devuelve cuántos turnos agendó. */
export async function tickAgent(opts: { now?: Date } = {}): Promise<{ agendados: number }> {
  const s = estado();
  if (s.running) return { agendados: 0 };
  s.running = true;
  try {
    // Con un cerebro externo, el despacho ya es durable y el agente incluido no contesta.
    if (despachoActivo()) return { agendados: 0 };
    const now = opts.now ?? new Date();
    // Margen para las que se descarten por reglas del reloj o del canal, que la consulta no ve.
    const filas = await candidatasDelBarrido(now, BARRIDO_TOPE_POR_PASADA * 3);
    const configurada = new Map<string, boolean>();
    let agendados = 0;
    for (const f of filas) {
      if (agendados >= BARRIDO_TOPE_POR_PASADA) break;
      let ok = configurada.get(f.organizationId);
      if (ok === undefined) {
        ok = await isAiConfiguredFor(f.organizationId).catch(() => false);
        configurada.set(f.organizationId, ok);
      }
      if (!ok) continue;
      const { coalesceMs } = await loadAgentPacing(f.organizationId);
      const clave = `${f.id}:${f.lastInboundId}`;
      const motivo = motivoNoPendiente({
        ...f,
        windowMs: windowMsFor(f.channel),
        coalesceMs,
        now,
        turnoEnCurso: turnoEnCurso(f.id),
        intentos: s.intentos.get(clave) ?? 0,
      });
      if (motivo || !f.lastInboundId) continue;
      // Un número ignorado se calla SIN traspaso ni aviso; se marca para no volver a verlo (y que no tape a las demás).
      if (await isConversationSilenced(f.organizationId, f.id)) {
        await marcarEntranteAtendido(f.organizationId, f.id, f.lastInboundId);
        continue;
      }
      if (s.intentos.size > INTENTOS_MAX_CLAVES) s.intentos.clear();
      s.intentos.set(clave, (s.intentos.get(clave) ?? 0) + 1);
      scheduleAgentTurn(f.id, f.lastInboundId, 0);
      agendados += 1;
    }
    if (agendados > 0) console.warn(`[agente] el barrido retomó ${agendados} turno(s) pendiente(s).`);
    return { agendados };
  } catch (err) {
    console.error("[agente] el barrido de turnos pendientes falló:", err instanceof Error ? err.message : err);
    return { agendados: 0 };
  } finally {
    s.running = false;
  }
}

export function startAgentSweeper(): void {
  const s = estado();
  if (s.timer) return;
  s.timer = setInterval(() => void tickAgent(), BARRIDO_INTERVALO_MS);
  s.timer.unref?.();
}
