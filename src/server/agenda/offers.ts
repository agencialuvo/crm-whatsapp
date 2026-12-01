import { asc, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";

/**
 * 015 — Memoria de lo ofrecido a una conversación (requisito INNEGOCIABLE).
 *
 * Sin fila aquí no hay reserva: es lo que impide que un modelo alucine un
 * horario que nunca se le ofreció al cliente. La oferta se reemplaza completa
 * en cada ronda (la vigente es siempre la última) y se limpia al reservar.
 */

export type OfferedSlot = { startUtc: string; label: string } & Partial<OfferTarget>;

/**
 * Etapa 2.2 — PARA QUÉ cita se calcularon los huecos ofrecidos: su servicio u oferta, su duración real y, si se
 * pidió, su profesional. Reservar uno de esos huecos usa ESTE objetivo, no lo que diga el modelo en ese turno:
 * así no se reserva un servicio de 90 min en un hueco calculado para uno de 30.
 */
export type OfferTarget = {
  serviceId: string | null;
  comboId: string | null;
  durationMinutes: number | null;
  staffId: string | null;
};

/** ¿La oferta guardó para qué cita era? (Una oferta de antes de la 0105 no lo sabe.) */
export function offerTargetOf(slot: OfferedSlot): OfferTarget | null {
  const t: OfferTarget = {
    serviceId: slot.serviceId ?? null,
    comboId: slot.comboId ?? null,
    durationMinutes: slot.durationMinutes ?? null,
    staffId: slot.staffId ?? null,
  };
  return t.serviceId || t.comboId || t.durationMinutes || t.staffId ? t : null;
}

/** Reemplaza TODA la oferta de la conversación, en una transacción. `target`: para qué cita se calculó. */
export async function replaceOffers(
  organizationId: string,
  conversationId: string,
  slots: OfferedSlot[],
  target?: Partial<OfferTarget> | null
): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx
      .delete(schema.offeredSlot)
      .where(
        scoped(
          schema.offeredSlot.organizationId,
          organizationId,
          eq(schema.offeredSlot.conversationId, conversationId)
        )
      );
    if (slots.length === 0) return;
    await tx.insert(schema.offeredSlot).values(
      slots.map((s) => ({
        id: newId("offeredSlot"),
        organizationId,
        conversationId,
        startUtc: new Date(s.startUtc),
        label: s.label,
        serviceId: target?.serviceId ?? null,
        comboId: target?.comboId ?? null,
        durationMinutes: target?.durationMinutes ?? null,
        staffId: target?.staffId ?? null,
      }))
    );
  });
}

export async function getOffers(
  organizationId: string,
  conversationId: string
): Promise<OfferedSlot[]> {
  const db = getDb();
  const rows = await db
    .select({
      startUtc: schema.offeredSlot.startUtc,
      label: schema.offeredSlot.label,
      serviceId: schema.offeredSlot.serviceId,
      comboId: schema.offeredSlot.comboId,
      durationMinutes: schema.offeredSlot.durationMinutes,
      staffId: schema.offeredSlot.staffId,
    })
    .from(schema.offeredSlot)
    .where(
      scoped(
        schema.offeredSlot.organizationId,
        organizationId,
        eq(schema.offeredSlot.conversationId, conversationId)
      )
    )
    .orderBy(asc(schema.offeredSlot.startUtc));

  return rows.map((r) => ({
    startUtc: r.startUtc.toISOString(),
    label: r.label,
    serviceId: r.serviceId,
    comboId: r.comboId,
    durationMinutes: r.durationMinutes,
    staffId: r.staffId,
  }));
}

export async function clearOffers(
  organizationId: string,
  conversationId: string
): Promise<void> {
  const db = getDb();
  await db
    .delete(schema.offeredSlot)
    .where(
      scoped(
        schema.offeredSlot.organizationId,
        organizationId,
        eq(schema.offeredSlot.conversationId, conversationId)
      )
    );
}

/**
 * ¿El instante pedido está entre los ofrecidos? Comparación por **epoch
 * exacto**: nada de tolerancias ni de comparar texto. Un ISO con otro offset
 * pero el mismo instante SÍ vale; un minuto de diferencia NO.
 *
 * La tolerancia sería la puerta por donde entra la alucinación: un modelo
 * inventa "el martes a las 10" con facilidad, y comparar exacto convierte eso
 * en un rechazo con la lista de lo que sí se ofreció.
 */
export function findOffered(
  offers: OfferedSlot[],
  whenISO: string
): OfferedSlot | null {
  const target = Date.parse(whenISO);
  if (Number.isNaN(target)) return null;
  return offers.find((o) => Date.parse(o.startUtc) === target) ?? null;
}

/** Igualdad de instante, expuesta para tests. */
export function sameInstant(a: string, b: string): boolean {
  const x = Date.parse(a);
  const y = Date.parse(b);
  return !Number.isNaN(x) && !Number.isNaN(y) && x === y;
}

/**
 * Encabezado del bloque de huecos que ve el modelo.
 *
 * Es una constante y no una cadena suelta porque hay DOS lados que dependen de
 * ella: quien la escribe (el turno del agente) y quien la lee (el mock de IA
 * del self-test). Con dos copias, el día que cambie la frase el guion pasaría
 * a verde sin ejercitar nada.
 */
export const CABECERA_HUECOS =
  "Horarios vigentes de esta conversación. Para book_slot usa el startUtc " +
  "EXACTO de la columna derecha, copiado tal cual:";

/**
 * Los huecos vigentes, en la forma en que el modelo puede usarlos.
 *
 * `book_slot` exige el `startUtc` y `findOffered` compara por epoch, sin
 * tolerancia. Pero al modelo solo le llegan el prompt y el historial de TEXTO,
 * donde están las etiquetas que leyó el cliente —«lun 7 sep, 11:00»— sin año,
 * sin zona y sin la fecha de hoy. Con eso, acertar el instante era cuestión de
 * suerte: el rechazo caía siempre en `slot_not_offered`, cuyo texto es fijo, y
 * la conversación se quedaba en bucle repitiendo la lista.
 *
 * Devuelve `null` sin oferta vigente, para que el modelo siga obligado a
 * ofrecer antes de reservar.
 *
 * Reportado por @Diony7004 en #50, con el diagnóstico ya hecho.
 */
export function mapaDeHuecosParaModelo(ofertas: OfferedSlot[]): string | null {
  if (ofertas.length === 0) return null;
  return [
    CABECERA_HUECOS,
    ...ofertas.map((o) => `- "${o.label}" → ${o.startUtc}`),
  ].join("\n");
}
