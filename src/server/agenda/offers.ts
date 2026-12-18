import { asc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { itemReservable, motivoOfertaVencida } from "@/lib/agent/oferta";
import { getSettings } from "@/server/agenda/settings";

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

/**
 * Las ofertas VIGENTES de la conversación. Las vencidas (más de 24 h guardadas, con el horario ya pasado o dentro
 * del aviso mínimo, o calculadas para un servicio u oferta que ya no se puede agendar: `motivoOfertaVencida`) no
 * se devuelven —ni se pueden reservar ni las ve el modelo— y se borran de paso, sin que un fallo al borrar
 * afecte la lectura.
 */
export async function getOffers(
  organizationId: string,
  conversationId: string,
  now: Date = new Date()
): Promise<OfferedSlot[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: schema.offeredSlot.id,
      startUtc: schema.offeredSlot.startUtc,
      label: schema.offeredSlot.label,
      offeredAt: schema.offeredSlot.offeredAt,
      serviceId: schema.offeredSlot.serviceId,
      comboId: schema.offeredSlot.comboId,
      durationMinutes: schema.offeredSlot.durationMinutes,
      staffId: schema.offeredSlot.staffId,
      serviceActive: schema.service.active,
      serviceDeletedAt: schema.service.deletedAt,
      serviceIsOther: schema.service.isOther,
      comboActive: schema.combo.active,
    })
    .from(schema.offeredSlot)
    .leftJoin(schema.service, eq(schema.service.id, schema.offeredSlot.serviceId))
    .leftJoin(schema.combo, eq(schema.combo.id, schema.offeredSlot.comboId))
    .where(
      scoped(
        schema.offeredSlot.organizationId,
        organizationId,
        eq(schema.offeredSlot.conversationId, conversationId)
      )
    )
    .orderBy(asc(schema.offeredSlot.startUtc));
  if (rows.length === 0) return [];

  // El aviso mínimo es del negocio; si no se puede leer, solo se descartan los horarios ya pasados.
  const minNoticeHours = await getSettings(organizationId)
    .then((s) => s.minNoticeHours)
    .catch(() => 0);

  const vigentes: typeof rows = [];
  const vencidas: string[] = [];
  for (const r of rows) {
    const reservable = r.serviceId
      ? itemReservable({ active: r.serviceActive, deletedAt: r.serviceDeletedAt, isOther: r.serviceIsOther })
      : r.comboId
        ? itemReservable({ active: r.comboActive })
        : true;
    const motivo = motivoOfertaVencida(
      { startUtc: r.startUtc.toISOString(), offeredAt: r.offeredAt },
      now,
      { minNoticeHours, itemReservable: reservable }
    );
    if (motivo) vencidas.push(r.id);
    else vigentes.push(r);
  }
  if (vencidas.length > 0) {
    await db
      .delete(schema.offeredSlot)
      .where(scoped(schema.offeredSlot.organizationId, organizationId, inArray(schema.offeredSlot.id, vencidas)))
      .catch((err) => console.warn(`[agenda] no pude limpiar ofertas vencidas: ${err}`));
  }

  return vigentes.map((r) => ({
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
  "Horarios vigentes de esta conversación. Para book_slot (o reschedule_booking, si es para mover una cita) " +
  "usa el startUtc EXACTO de la columna derecha, copiado tal cual. Esa columna está en UTC: al cliente dile " +
  "SOLO la hora de la izquierda (local, en 12 h):";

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
