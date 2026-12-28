import { asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import {
  registrarInteresSchema,
  type FuenteInteres,
  type InteresDto,
  type RegistrarInteresInput,
  type ResultadoInteres,
} from "@/lib/segments/interes";
import { findActiveAdFlow } from "@/server/attribution/ad-flow";

/**
 * Segmentos (Paso 2) — la ÚNICA puerta que escribe `contact_interest`.
 *
 * Es contexto, no operación: ningún gancho (anuncio, agente) puede romper el mensaje del cliente ni el turno por
 * esto, así que los `…Seguro` nunca lanzan. Todo pasa por `scoped()`, y un contacto, servicio u oferta de OTRA
 * organización responde igual que uno que no existe.
 */

const ci = schema.contactInterest;

/** Tope de intereses que se leen por contacto (un contacto real tiene un puñado). */
const MAX_INTERESES_POR_CONTACTO = 20;

/**
 * Registra (o refresca) el interés de un contacto en un servicio u oferta. Idempotente: la misma tripleta
 * (contacto, destino, fuente) no duplica filas; solo mueve `last_seen_at` y la referencia.
 */
export async function registrarInteres(organizationId: string, raw: RegistrarInteresInput): Promise<ResultadoInteres> {
  const parsed = registrarInteresSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, motivo: "invalid" };
  const input = parsed.data;
  const db = getDb();

  const [contacto] = await db
    .select({ id: schema.contact.id })
    .from(schema.contact)
    .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, input.contactId)))
    .limit(1);
  if (!contacto) return { ok: false, motivo: "contact_not_found" };

  // El destino debe ser de ESTA organización. «Otro» no es del catálogo y un servicio archivado ya no se ofrece.
  if (input.serviceId) {
    const s = schema.service;
    const [fila] = await db
      .select({ id: s.id })
      .from(s)
      .where(scoped(s.organizationId, organizationId, eq(s.id, input.serviceId), eq(s.isOther, false), isNull(s.deletedAt)))
      .limit(1);
    if (!fila) return { ok: false, motivo: "target_not_found" };
  } else if (input.comboId) {
    const c = schema.combo;
    const [fila] = await db
      .select({ id: c.id })
      .from(c)
      .where(scoped(c.organizationId, organizationId, eq(c.id, input.comboId)))
      .limit(1);
    if (!fila) return { ok: false, motivo: "target_not_found" };
  }

  const ahora = new Date();
  const values = {
    id: newId("contactInterest"),
    organizationId,
    contactId: input.contactId,
    serviceId: input.serviceId ?? null,
    comboId: input.comboId ?? null,
    source: input.source,
    sourceRef: input.sourceRef ?? null,
    firstSeenAt: ahora,
    lastSeenAt: ahora,
  };
  // Dos índices únicos PARCIALES (uno por tipo de destino): el objetivo del conflicto debe nombrar el correcto.
  const esServicio = !!input.serviceId;
  const [fila] = await db
    .insert(ci)
    .values(values)
    .onConflictDoUpdate({
      target: esServicio
        ? [ci.organizationId, ci.contactId, ci.serviceId, ci.source]
        : [ci.organizationId, ci.contactId, ci.comboId, ci.source],
      targetWhere: esServicio ? sql`${ci.serviceId} is not null` : sql`${ci.comboId} is not null`,
      set: { lastSeenAt: ahora, ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}) },
    })
    // xmax = 0 solo en una fila recién insertada (no en una actualizada por el conflicto).
    .returning({ creado: sql<boolean>`(xmax = 0)` });
  return { ok: true, creado: !!fila?.creado };
}

/** Como `registrarInteres`, pero NUNCA lanza: para ganchos en medio del mensaje del cliente o del turno del agente. */
export async function registrarInteresSeguro(organizationId: string, input: RegistrarInteresInput): Promise<void> {
  try {
    await registrarInteres(organizationId, input);
  } catch (err) {
    console.warn(
      `[segmentos] no se registró el interés del contacto ${input.contactId} (org ${organizationId}):`,
      err instanceof Error ? err.message : err
    );
  }
}

/**
 * Fuente «anuncio»: si el anuncio del que llegó tiene un flujo de enrutamiento ACTIVO con servicio u oferta, ese es su
 * interés. Sin flujo (o sin destino) no se inventa nada. Nunca lanza.
 */
export async function registrarInteresDeAnuncio(input: {
  organizationId: string;
  contactId: string;
  sourceId: string | null;
}): Promise<void> {
  if (!input.sourceId) return;
  try {
    const flujo = await findActiveAdFlow(input.organizationId, input.sourceId);
    if (!flujo || (!flujo.serviceId && !flujo.comboId)) return;
    await registrarInteres(input.organizationId, {
      contactId: input.contactId,
      serviceId: flujo.serviceId,
      comboId: flujo.comboId,
      source: "ad",
      sourceRef: input.sourceId,
    });
  } catch (err) {
    console.warn(
      `[segmentos] no se registró el interés del anuncio ${input.sourceId}:`,
      err instanceof Error ? err.message : err
    );
  }
}

/** Fuente «agente»: el servicio u oferta que el cliente nombró en la conversación. Nunca lanza. */
export function registrarInteresDelAgente(input: {
  organizationId: string;
  contactId: string;
  conversationId: string;
  kind: "service" | "combo";
  itemId: string;
}): Promise<void> {
  return registrarInteresSeguro(input.organizationId, {
    contactId: input.contactId,
    ...(input.kind === "service" ? { serviceId: input.itemId } : { comboId: input.itemId }),
    source: "agent",
    sourceRef: input.conversationId,
  });
}

/** Fuente «manual»: lo marca una persona (UI o API). Devuelve el resultado para poder decirle por qué no. */
export function marcarInteresManual(
  organizationId: string,
  input: Omit<RegistrarInteresInput, "source" | "sourceRef">
): Promise<ResultadoInteres> {
  return registrarInteres(organizationId, { ...input, source: "manual" });
}

/** Quita un interés marcado a mano (los de anuncio y agente son un hecho y no se borran desde aquí). */
export async function quitarInteresManual(
  organizationId: string,
  input: { contactId: string; serviceId?: string | null; comboId?: string | null }
): Promise<boolean> {
  if (!!input.serviceId === !!input.comboId) return false;
  const destino = input.serviceId ? eq(ci.serviceId, input.serviceId) : eq(ci.comboId, input.comboId!);
  const borradas = await getDb()
    .delete(ci)
    .where(scoped(ci.organizationId, organizationId, eq(ci.contactId, input.contactId), eq(ci.source, "manual"), destino))
    .returning({ id: ci.id });
  return borradas.length > 0;
}

/** Los intereses de varios contactos (una audiencia o una página de la vista previa), del más reciente al más viejo. */
export async function interesesDeContactos(
  organizationId: string,
  contactIds: readonly string[]
): Promise<Map<string, InteresDto[]>> {
  const out = new Map<string, InteresDto[]>();
  if (contactIds.length === 0) return out;
  const nombreDe = sql<string>`coalesce(${schema.service.name}, ${schema.combo.name}, '')`;
  const filas = await getDb()
    .select({
      id: ci.id,
      contactId: ci.contactId,
      serviceId: ci.serviceId,
      comboId: ci.comboId,
      source: ci.source,
      firstSeenAt: ci.firstSeenAt,
      lastSeenAt: ci.lastSeenAt,
      nombre: nombreDe,
    })
    .from(ci)
    .leftJoin(schema.service, eq(schema.service.id, ci.serviceId))
    .leftJoin(schema.combo, eq(schema.combo.id, ci.comboId))
    .where(scoped(ci.organizationId, organizationId, inArray(ci.contactId, [...contactIds])))
    .orderBy(desc(ci.lastSeenAt), asc(ci.id));
  for (const f of filas) {
    const lista = out.get(f.contactId) ?? [];
    if (lista.length >= MAX_INTERESES_POR_CONTACTO) continue;
    lista.push({
      id: f.id,
      serviceId: f.serviceId,
      comboId: f.comboId,
      nombre: f.nombre,
      tipo: f.serviceId ? "servicio" : "oferta",
      source: f.source as FuenteInteres,
      firstSeenAt: f.firstSeenAt.toISOString(),
      lastSeenAt: f.lastSeenAt.toISOString(),
    });
    out.set(f.contactId, lista);
  }
  return out;
}

/** Los intereses de UN contacto. */
export async function interesesDeContacto(organizationId: string, contactId: string): Promise<InteresDto[]> {
  return (await interesesDeContactos(organizationId, [contactId])).get(contactId) ?? [];
}
