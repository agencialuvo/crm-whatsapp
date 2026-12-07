import { and, asc, desc, eq, gte, isNull, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import {
  ANALISIS_MAX_CANDIDATAS,
  ANALISIS_VENTANA_DIAS,
} from "@/lib/conversation-analysis/config";
import { partesDeNombre } from "@/lib/conversation-analysis/anonimizar";
import type { MensajeAnalizable } from "@/lib/conversation-analysis/compactar";
import type { Candidata } from "@/lib/conversation-analysis/muestreo";

/**
 * 049 — Lo que el análisis lee de la base. TODO por `scoped()` / `organization_id` explícito en ambas tablas: una
 * corrida de una organización nunca ve mensajes de otra. Solo conversaciones reales de WhatsApp (`is_test = false`).
 *
 * «Equipo» = un saliente de una persona (`operator` o `manual`, el eco del teléfono; o sin origen en filas viejas) que
 * no es IA: no cuentan automatizaciones ni plantillas (misma idea que `esRespuestaDePersona`).
 */

/** Tope de mensajes que se leen por conversación (los más recientes): acota la memoria; el hilo ya se recorta. */
const MAX_MENSAJES_POR_CONVERSACION = 200;

export async function listarCandidatas(organizationId: string, ahora: Date): Promise<Candidata[]> {
  const db = getDb();
  const m = schema.message;
  const c = schema.conversation;
  const desde = new Date(ahora.getTime() - ANALISIS_VENTANA_DIAS * 86_400_000);
  const esEquipo = sql`${m.direction} = 'out' and ${m.aiGenerated} = false and ${m.origin} not in ('ai', 'automation', 'template')`;
  const filas = await db
    .select({
      id: c.id,
      isTest: c.isTest,
      channel: c.channel,
      handoffAt: c.handoffAt,
      mensajes: sql<number>`count(*)::int`,
      cliente: sql<number>`(count(*) filter (where ${m.direction} = 'in'))::int`,
      equipo: sql<number>`(count(*) filter (where ${esEquipo}))::int`,
      ultimoEntrante: sql<Date | null>`max(${m.createdAt}) filter (where ${m.direction} = 'in')`,
      // El último saliente que NO es una automatización ni una plantilla: es lo que cuenta para el abandono.
      ultimoSaliente: sql<Date | null>`max(${m.createdAt}) filter (where ${m.direction} = 'out' and ${m.origin} not in ('automation', 'template'))`,
      tieneCita: sql<boolean>`exists (
        select 1 from ${schema.booking} b
        where b.organization_id = ${c.organizationId} and b.conversation_id = ${c.id}
          and b.kind = 'session' and b.status <> 'cancelada')`,
    })
    .from(c)
    .innerJoin(m, and(eq(m.conversationId, c.id), eq(m.organizationId, c.organizationId)))
    .where(
      scoped(
        c.organizationId,
        organizationId,
        eq(c.isTest, false),
        eq(c.channel, "whatsapp"),
        gte(c.lastMessageAt, desde)
      )
    )
    .groupBy(c.id)
    .orderBy(desc(c.lastMessageAt))
    .limit(ANALISIS_MAX_CANDIDATAS);

  const fecha = (v: Date | string | null): Date | null => (v ? new Date(v) : null);
  return filas.map((f) => ({
    id: f.id,
    isTest: f.isTest,
    channel: f.channel,
    mensajesCliente: f.cliente,
    mensajesEquipo: f.equipo,
    mensajes: f.mensajes,
    tieneCita: f.tieneCita,
    traspaso: f.handoffAt !== null,
    ultimoEntrante: fecha(f.ultimoEntrante),
    ultimoSaliente: fecha(f.ultimoSaliente),
  }));
}

/**
 * Los mensajes de UNA conversación de la organización y las palabras del nombre del contacto (para borrarlo del texto).
 * `null` si la conversación no es de esa organización.
 */
export async function cargarMensajes(
  organizationId: string,
  conversationId: string
): Promise<{ mensajes: MensajeAnalizable[]; nombres: string[] } | null> {
  const db = getDb();
  const c = schema.conversation;
  const [conv] = await db
    .select({ id: c.id, contactName: schema.contact.name })
    .from(c)
    .leftJoin(schema.contact, and(eq(schema.contact.id, c.contactId), eq(schema.contact.organizationId, c.organizationId)))
    .where(scoped(c.organizationId, organizationId, eq(c.id, conversationId), eq(c.isTest, false)))
    .limit(1);
  if (!conv) return null;

  const m = schema.message;
  const filas = await db
    .select({
      direction: m.direction,
      origin: m.origin,
      aiGenerated: m.aiGenerated,
      type: m.type,
      text: m.text,
      createdAt: m.createdAt,
    })
    .from(m)
    .where(scoped(m.organizationId, organizationId, eq(m.conversationId, conversationId), ne(m.status, "failed")))
    .orderBy(desc(m.createdAt))
    .limit(MAX_MENSAJES_POR_CONVERSACION);
  filas.reverse();
  return { mensajes: filas, nombres: partesDeNombre(conv.contactName) };
}

/** Lo que el negocio tiene configurado hoy: el contexto del informe. Todo por `scoped()`. */
export async function cargarConfigActual(organizationId: string) {
  const db = getDb();
  const [perfil] = await db
    .select({ tone: schema.agentProfile.tone, greeting: schema.agentProfile.greeting, escalationRules: schema.agentProfile.escalationRules })
    .from(schema.agentProfile)
    .where(scoped(schema.agentProfile.organizationId, organizationId))
    .limit(1);
  const kb = await db
    .select({ question: schema.kbEntry.question, kind: schema.kbEntry.kind })
    .from(schema.kbEntry)
    .where(scoped(schema.kbEntry.organizationId, organizationId))
    .orderBy(asc(schema.kbEntry.createdAt))
    .limit(60);
  const servicios = await db
    .select({ name: schema.service.name })
    .from(schema.service)
    .where(scoped(schema.service.organizationId, organizationId, eq(schema.service.active, true), isNull(schema.service.deletedAt)))
    .limit(30)
    .catch(() => [] as { name: string }[]);
  const combos = await db
    .select({ name: schema.combo.name })
    .from(schema.combo)
    .where(scoped(schema.combo.organizationId, organizationId, eq(schema.combo.active, true)))
    .limit(30)
    .catch(() => [] as { name: string }[]);
  return {
    tono: perfil?.tone ?? null,
    saludo: perfil?.greeting ?? null,
    reglasEscalado: perfil?.escalationRules ?? null,
    preguntasKb: kb.map((k) => k.question).filter((q): q is string => !!q),
    catalogo: [...servicios, ...combos].map((x) => x.name),
  };
}
