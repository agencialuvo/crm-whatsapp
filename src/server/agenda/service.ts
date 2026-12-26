import { intersectHours, type EventHours } from "@/lib/event-hours";
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { parseMeetingLink } from "@/lib/meeting-link";
import { addDaysISO, dayIsoInTz, labelInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { withinAdvanceWindow } from "@/lib/event-types";
import type { FormAnswerItem } from "@/lib/event-form";
import { fullDayBlock } from "@/lib/time/calendar";
import { CONNECTOR_META, type ConnectorId } from "@/lib/agenda-connectors";
import {
  computeAvailability,
  findSlot,
  type AvailableSlot,
  type SlotTarget,
  explainSlot,
  isActiveStaff,
} from "@/server/agenda/availability";
import { getSettings, type CalendarSettings } from "@/server/agenda/settings";
import { itemDurationMinutes } from "@/server/agenda/item-duration";
import {
  clearOffers,
  findOffered,
  getOffers,
  offerTargetOf,
  replaceOffers,
  type OfferedSlot,
} from "@/server/agenda/offers";
import {
  bindConnector,
  markConnectorAuthError,
} from "@/server/agenda/connectors";
import { ConnectorError } from "@/server/agenda/connectors/types";
import { advanceLeadForContact } from "@/server/leads/auto-stage";
import {
  onBookingClosed,
  onBookingCompleted,
  onBookingConfirmed,
  onBookingCreated,
  onBookingNoShow,
  onBookingRescheduled,
} from "@/server/automation/triggers";
import { publish } from "@/server/events/bus";
import { notify } from "@/server/notifications/service";
import { requestCalendarSync } from "@/server/agenda/calendar-sync/sync";
import { shortClientName } from "@/server/agenda/calendar-sync/event";
import { getGoogleConnectionInfo } from "@/server/agenda/connectors/google-credentials";
import { citasDelContacto } from "@/server/agenda/citas-contacto";
import { bookingLinkContextFor, logBookingChange, type ChangeActor } from "@/server/agenda/booking-link";
import { releaseExpiredHolds } from "@/server/agenda/payment-holds";
import { holdExpiry } from "@/lib/booking-payment";
import {
  decidirDuplicado,
  decidirReprogramar,
  ofertaSirveParaCita,
  type VeredictoDuplicado,
} from "@/lib/agent/agenda-guard";

/**
 * 015 — Ciclo de vida de la cita y las dos reglas INNEGOCIABLES:
 *
 *  1. Quien conduce la conversación (agente in-process o cerebro externo) solo
 *     puede reservar un instante que ya se ofreció a ESA conversación
 *     (`offered_slot`, comparación por epoch exacto).
 *  2. Al confirmar se re-valida el hueco y la base lo cierra con su índice
 *     único parcial; si se ocupó, se responde `slot_taken` con alternativas
 *     frescas y NO se crea nada. Nunca se confirma una reserva que no se creó.
 *
 * Y una regla de honestidad: la entrega de la reunión (el conector) corre
 * DESPUÉS de escribir la verdad del CRM y es best-effort. Si el proveedor está
 * caído, la cita se crea igual con el enlace pendiente — un tercero no puede
 * costarnos la conversión, ni hacernos prometer un enlace que no existe.
 */

export type BookingErrorCode =
  | "slot_taken"
  | "slot_not_offered"
  | "not_found"
  | "invalid"
  /** Paso 4: un bloqueo traído de Google Calendar; se cambia allí, no en Vocero. */
  | "external_block"
  /** D6 — El contacto ya tiene una cita vigente: el agente (y el bot) no agendan una segunda. `existing` la describe. */
  | "already_booked"
  /** D6 — Al reprogramar, el contacto tiene dos o más citas vigentes: lo decide una persona (handoff). */
  | "ambiguous_booking"
  /** D3 — El agente ya movió esta cita el máximo de veces: lo decide una persona (handoff). */
  | "reschedule_limit"
  /** El estado de la cita no admite esa acción (cancelar una cobrada, mover una realizada). */
  | "not_allowed"
  /** Enlaces de reserva — el tipo de evento ya llegó a su tope de reservas de ese día. */
  | "day_full";

/** La cita que ya tiene el contacto (en `already_booked`). */
export type ExistingBooking = { bookingId: string; startUtc: string; label: string };

export class BookingError extends Error {
  code: BookingErrorCode;
  /**
   * Horarios para re-ofrecer. En `slot_taken` son alternativas frescas YA
   * registradas como la nueva oferta de la conversación; en `slot_not_offered`
   * es lo que sí se había ofrecido.
   */
  slots: OfferedSlot[];
  /** Solo en `already_booked`: la cita vigente que ya tiene. */
  existing?: ExistingBooking;

  constructor(
    code: BookingErrorCode,
    message: string,
    slots: OfferedSlot[] = [],
    existing?: ExistingBooking
  ) {
    super(message);
    this.name = "BookingError";
    this.code = code;
    this.slots = slots;
    this.existing = existing;
  }
}

type BookingRow = typeof schema.booking.$inferSelect;

export type BookingResult = {
  booking: BookingRow;
  meetingLink: string | null;
  linkPending: boolean;
  label: string;
  /** Paso 4: la reserva quedó `pendiente_pago` (retiene el hueco hasta `booking.holdExpiresAt`; aún no se confirma). */
  paymentPending?: boolean;
};

/** Cuántas alternativas se devuelven cuando el hueco se ocupó. */
const FRESH_ALTERNATIVES = 3;

/**
 * Enlaces de reserva — las reglas PROPIAS del tipo de evento con el que se reserva (`source: "booking_link"`). El
 * motor sigue siendo el mismo (horario, turnos, bloqueos, cupos, índice único); esto solo cambia el respiro, el
 * aviso mínimo, la ventana, el tope diario y cómo se entrega la reunión.
 */
export type EventBookingRules = {
  eventTypeId: string;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  dailyBookingLimit: number | null;
  /** Paso C: días y franjas propios (null = el horario del negocio). Se cruzan con el horario general. */
  customHours?: EventHours | null;
  /**
   * `skip`: el evento no usa el conector de reuniones (presencial, llamada o sala fija): no se crea ninguna reunión y
   * `meetingLink` es el enlace fijo (o null). `connector`: videollamada con el conector del negocio (Meet, Zoom…).
   */
  delivery: { kind: "skip"; meetingLink: string | null } | { kind: "connector" };
};

/** Las reglas del evento sobre los ajustes del negocio: aviso mínimo y, si las hay, sus días/horas propios. */
function withEventRules<T extends { weeklyHours: EventHours; minNoticeHours: number }>(settings: T, rules: EventBookingRules): T {
  return {
    ...settings,
    minNoticeHours: rules.minNoticeMinutes / 60,
    weeklyHours: intersectHours(settings.weeklyHours, rules.customHours),
  };
}

export async function createSessionBooking(input: {
  organizationId: string;
  startUtc: string;
  source: "manual" | "ai" | "booking_link";
  /** Solo con `source: "booking_link"`: las reglas del tipo de evento. */
  eventRules?: EventBookingRules;
  /** Paso 2: las respuestas del formulario del evento ya validadas (foto legible); null/ausente = sin formulario. */
  formAnswers?: FormAnswerItem[] | null;
  /**
   * Paso 4 — El evento cobra: la reserva nace `pendiente_pago` y retiene el hueco `holdMinutes`; se confirma con
   * `confirmBookingPayment` (booking-payment.ts). Solo con `source: "booking_link"`.
   */
  payment?: { mode: "deposit" | "full_payment"; amountCents: number; currency: string; holdMinutes: number };
  /** Obligatoria en el camino conversacional; de ella sale el contacto. */
  conversationId?: string | null;
  /** Camino manual del operador. */
  contactId?: string | null;
  /**
   * El profesional que atiende. Sin él («cualquiera disponible», la IA y el bot) se elige uno libre que dé el
   * servicio y trabaje toda la duración; con él, tiene que estar libre él. Sin equipo, la cita no lleva.
   */
  staffId?: string | null;
  /** Módulo SALON: el servicio u oferta de la cita y cuánto dura (si no, una franja). */
  serviceId?: string | null;
  comboId?: string | null;
  durationMinutes?: number;
  notes?: string | null;
  /**
   * true ⇒ exige que el instante figure entre los ofrecidos a la conversación
   * (agente/bot). El operador elige de la disponibilidad que está viendo, así
   * que reserva sin oferta previa.
   */
  requireOffer: boolean;
  now?: Date;
}): Promise<BookingResult> {
  const db = getDb();
  const loaded = await getSettings(input.organizationId);
  // El aviso mínimo es para el cliente: quien agenda a mano puede saltárselo (el respiro no).
  const rules = input.source === "booking_link" ? input.eventRules : undefined;
  if (input.source === "booking_link" && !rules) {
    throw new BookingError("invalid", "Falta el tipo de evento de la reserva");
  }
  // Un evento fija su propio aviso mínimo (en minutos); el resto de los orígenes, como siempre.
  const settings =
    input.source === "manual"
      ? { ...loaded, minNoticeHours: 0 }
      : rules
        ? withEventRules(loaded, rules)
        : loaded;

  if (Number.isNaN(Date.parse(input.startUtc))) {
    throw new BookingError("invalid", "Instante inválido");
  }
  // Ventana máxima a futuro del evento, por día del negocio.
  if (rules && !withinAdvanceWindow(new Date(input.startUtc), input.now ?? new Date(), settings.timezone, rules.maxAdvanceDays)) {
    throw new BookingError("invalid", "Ese día queda fuera de los días que se pueden reservar");
  }

  // Contexto de la conversación: contacto y si es del Laboratorio.
  let isTest = false;
  let contactId = input.contactId ?? null;
  let contactName = "";
  if (input.conversationId) {
    const rows = await db
      .select({
        contactId: schema.conversation.contactId,
        isTest: schema.conversation.isTest,
      })
      .from(schema.conversation)
      .where(
        scoped(
          schema.conversation.organizationId,
          input.organizationId,
          eq(schema.conversation.id, input.conversationId)
        )
      )
      .limit(1);
    const conv = rows[0];
    if (!conv) throw new BookingError("not_found", "Conversación no encontrada");
    isTest = conv.isTest;
    contactId = contactId ?? conv.contactId;
  }

  if (!contactId) {
    throw new BookingError("invalid", "La cita necesita un contacto");
  }
  contactName = await getContactName(input.organizationId, contactId);
  const ahora = input.now ?? new Date();

  // D6 — Quien agenda solo (agente y bot, `source: "ai"`) no duplica: si el contacto ya tiene una cita vigente, la
  // segunda no se crea. Pedir el MISMO instante es un reintento (idempotente: devuelve la existente, sin avisos);
  // otro horario es `already_booked`. Va ANTES de mirar la oferta: tras reservar la oferta se borra, y un reintento
  // no debe terminar en «ese horario no se ofreció». Las reservas del operador (`manual`) no pasan por aquí.
  if (input.source === "ai") {
    const previas = await citasDelContacto(db, input.organizationId, contactId, ahora, isTest);
    const veredicto = decidirDuplicado(previas, input.startUtc, ahora, isTest);
    if (veredicto.tipo !== "libre") {
      return await resolverDuplicado(veredicto, previas, settings, input.organizationId, input.conversationId);
    }
  }

  // REGLA 1: solo se reserva lo que se ofreció.
  if (input.requireOffer) {
    if (!input.conversationId) {
      throw new BookingError(
        "invalid",
        "Se necesita la conversación para validar la oferta"
      );
    }
    const offers = await getOffers(input.organizationId, input.conversationId, ahora);
    const offered = findOffered(offers, input.startUtc);
    if (!offered) {
      throw new BookingError(
        "slot_not_offered",
        "Ese horario no se ofreció en esta conversación",
        offers
      );
    }
    // Etapa 2.2 — Se reserva la MISMA cita para la que se calculó el hueco: su servicio u oferta y su duración
    // (y su profesional, si se pidió al ofrecer). Lo que diga quien reserva no lo cambia.
    const ofrecida = offerTargetOf(offered);
    if (ofrecida && (ofrecida.serviceId || ofrecida.comboId || ofrecida.durationMinutes)) {
      input = {
        ...input,
        serviceId: ofrecida.serviceId,
        comboId: ofrecida.comboId,
        durationMinutes: ofrecida.durationMinutes ?? undefined,
      };
    }
    if (ofrecida?.staffId) input = { ...input, staffId: ofrecida.staffId };
  }

  const leadRows = await db
    .select({ id: schema.lead.id })
    .from(schema.lead)
    .where(
      scoped(
        schema.lead.organizationId,
        input.organizationId,
        eq(schema.lead.contactId, contactId)
      )
    )
    .limit(1);

  // 0104 / Etapa 2.2 — Una cita NUEVA solo con un servicio u oferta de este negocio que se ofrezca (activo y,
  // si es servicio, no archivado). Las citas que ya lo tenían siguen intactas y se pueden cobrar.
  await assertBookableItem(input.organizationId, input);

  // La cita dura lo que dura su servicio u oferta (todas las franjas que abarca tienen que estar libres): la
  // misma regla con la que se calcularon los huecos (`itemDurationMinutes`).
  const durationMinutes =
    input.durationMinutes ??
    (await itemDurationMinutes(db, input.organizationId, input)) ??
    settings.slotMinutes;
  const target: SlotTarget = {
    durationMinutes,
    serviceId: input.serviceId ?? null,
    comboId: input.comboId ?? null,
    staffId: input.staffId ?? null,
    // Solo el operador puede asignar a alguien que no recibe citas (cubrir una ausencia, por ejemplo).
    allowExcludedStaff: input.source === "manual" && !!input.staffId,
    // El respiro propio del tipo de evento (el del negocio siempre se respeta como mínimo).
    ...(rules && { bufferBeforeMinutes: rules.bufferBeforeMinutes, bufferAfterMinutes: rules.bufferAfterMinutes }),
  };

  // REGLA 2: bajo el candado de la agenda de este negocio, el hueco se re-valida y se elige profesional. Dos
  // reservas simultáneas pasan una detrás de otra, así la segunda ya ve a la primera (también las que se
  // cruzan sin empezar a la misma hora, que el índice único no ve). Si aun así la base rechaza la fila
  // (23505: alguien que no pasa por aquí ocupó ese instante), se prueba con el siguiente libre.
  // Paso 4: solo una reserva por enlace de un evento que cobra retiene el hueco a la espera del pago.
  const charge = rules && !isTest ? (input.payment ?? null) : null;
  const outcome = await db.transaction(async (tx) => {
    await lockAgenda(tx, input.organizationId);
    // Paso 4: las retenciones de pago vencidas sueltan su hueco (el índice único todavía las contaría).
    await releaseExpiredHolds(tx, input.organizationId, ahora);
    // D6 — Otra vez, ya con el candado: dos «book_slot» simultáneos del mismo contacto pasan uno tras otro y el
    // segundo ve la cita del primero.
    if (input.source === "ai") {
      const previas = await citasDelContacto(tx, input.organizationId, contactId, ahora, isTest);
      const veredicto = decidirDuplicado(previas, input.startUtc, ahora, isTest);
      if (veredicto.tipo !== "libre") return { slot: null, booking: null, duplicado: { veredicto, previas } };
    }
    const slot = await findSlot(input.organizationId, input.startUtc, {
      ...target,
      now: input.now,
      settings,
      db: tx,
    });
    if (!slot) return { slot: null, booking: null };
    // Tope diario del evento: se cuenta con el candado puesto, así dos reservas simultáneas no lo pasan.
    if (rules?.dailyBookingLimit != null) {
      const taken = await countEventBookingsOnDay(tx, input.organizationId, rules.eventTypeId, slot.startUtc, settings.timezone, undefined, ahora);
      if (taken >= rules.dailyBookingLimit) return { slot, booking: null, dayFull: true };
    }
    const candidates: (string | null)[] = slot.staffIds.length > 0 ? slot.staffIds : [null];
    for (const staffId of candidates) {
      try {
        const row = await tx.transaction(async (sp) => {
          const inserted = await sp
            .insert(schema.booking)
            .values({
              id: newId("booking"),
              organizationId: input.organizationId,
              kind: "session",
              source: input.source,
              eventTypeId: rules?.eventTypeId ?? null,
              formAnswers: input.formAnswers && input.formAnswers.length > 0 ? input.formAnswers : null,
              ...(charge && { status: "pendiente_pago" as const, holdExpiresAt: holdExpiry(ahora, charge.holdMinutes) }),
              contactId,
              conversationId: input.conversationId ?? null,
              leadId: leadRows[0]?.id ?? null,
              scheduledAt: new Date(slot.startUtc),
              durationMinutes,
              // Copia histórica: si el negocio cambia de conector, esta cita conserva
              // el que le tocó y sigue hablando con él al moverse o cancelarse.
              connector: settings.connector,
              isTest,
              staffId,
              serviceId: input.serviceId ?? null,
              comboId: input.comboId ?? null,
              notes: input.notes ?? null,
            })
            .returning();
          if (charge) {
            await sp.insert(schema.bookingPayment).values({
              id: newId("bookingPayment"),
              organizationId: input.organizationId,
              bookingId: inserted[0]!.id,
              mode: charge.mode,
              amountCents: charge.amountCents,
              currency: charge.currency,
            });
          }
          return inserted[0]!;
        });
        return { slot, booking: row };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    return { slot, booking: null };
  });

  if (outcome.duplicado) {
    const { veredicto, previas } = outcome.duplicado;
    return await resolverDuplicado(veredicto, previas, settings, input.organizationId, input.conversationId);
  }
  if ("dayFull" in outcome && outcome.dayFull) {
    throw new BookingError("day_full", "Ese día ya no tiene lugares disponibles");
  }
  if (!outcome.slot) {
    throw new BookingError(
      "slot_taken",
      "Ese horario ya no está disponible",
      await refreshOffer(input.organizationId, input.conversationId, {
        now: input.now,
        target,
      })
    );
  }
  if (!outcome.booking) {
    // Todos los que estaban libres se ocuparon en el instante: sin cita creada.
    throw new BookingError(
      "slot_taken",
      "Ese horario acaba de ocuparse",
      await refreshOffer(input.organizationId, input.conversationId, {
        now: input.now,
        target,
      })
    );
  }
  const slot = outcome.slot;
  const booking: BookingRow = outcome.booking;

  // La oferta cumplió su propósito.
  if (input.conversationId) {
    await clearOffers(input.organizationId, input.conversationId).catch(
      (err) => {
        console.warn(`[agenda] no pude limpiar la oferta: ${err}`);
      }
    );
  }

  // Paso 4: con cobro, la reserva solo retiene el hueco. Sin reunión, sin Google Calendar, sin confirmación ni
  // recordatorios y sin aviso al equipo: todo eso sale al confirmarse el pago (`completeNewBooking`).
  if (booking.status === "pendiente_pago") {
    await logBookingChange({ organizationId: input.organizationId, bookingId: booking.id, kind: "created", actor: "client", toAt: booking.scheduledAt });
    publish(input.organizationId, { type: "booking.updated", data: { bookingId: booking.id } });
    return {
      booking,
      meetingLink: null,
      linkPending: false,
      label: labelInTz(slot.startUtc, settings.timezone),
      paymentPending: true,
    };
  }

  return await completeNewBooking({
    booking,
    rules,
    settings,
    contactName,
    contactId,
    isTest,
    source: input.source,
    startUtc: slot.startUtc,
    logCreated: true,
  });
}

/**
 * Todo lo que pasa cuando una cita NUEVA queda confirmada: la reunión, Google Calendar, el avance del lead, el historial,
 * la confirmación y los recordatorios (automatizaciones) y el aviso al equipo. Lo usa `createSessionBooking` (cita sin
 * cobro) y la confirmación del pago (Paso 4: `confirmBookingPayment`), así una cita pagada sale igual que una gratis.
 * Ninguno de estos efectos puede revertir la cita.
 */
export async function completeNewBooking(input: {
  booking: BookingRow;
  rules: EventBookingRules | undefined;
  settings: CalendarSettings;
  contactName: string;
  contactId: string;
  isTest: boolean;
  source: "manual" | "ai" | "booking_link";
  startUtc: string;
  /** false cuando el historial ya tiene «creada» (la cita nació pendiente de pago). */
  logCreated: boolean;
}): Promise<BookingResult> {
  const { booking, rules, settings, contactName, contactId, isTest, source, startUtc } = input;
  const organizationId = booking.organizationId;
  // Un evento presencial, de llamada o con sala fija no pide reunión al conector: solo se guarda su enlace fijo.
  const delivered =
    rules?.delivery.kind === "skip"
      ? await persistDelivery(booking.id, {
          externalRef: null,
          meetingLink: parseMeetingLink(rules.delivery.meetingLink),
          linkPending: false,
        })
      : await deliverMeeting(booking, settings, contactName);
  // Paso 3: publicarla en Google Calendar (si está encendido). En segundo plano: nunca la retrasa.
  await requestCalendarSync(organizationId, delivered.id);
  // 044: agendar una cita lleva al lead a «Interesado» (solo desde Nuevo / En conversación, nunca hacia atrás;
  // una cita de prueba no mueve nada). Reemplaza al antiguo «avanza una etapa» sin mirar cuál era.
  if (!isTest) {
    await advanceLeadForContact({ organizationId, contactId, rule: "booking" });
  }

  publish(organizationId, {
    type: "booking.updated",
    data: { bookingId: delivered.id },
  });

  // Automatizaciones: una cita nueva puede arrancar un flujo (recordatorios). Nunca lanza, y una cita de
  // prueba jamás dispara nada.
  // Paso 3: la cita por enlace queda en su historial y presta sus datos (evento, lugar, enlace de gestión…) a la
  // confirmación y a los recordatorios.
  if (rules && input.logCreated) {
    await logBookingChange({ organizationId, bookingId: delivered.id, kind: "created", actor: "client", toAt: delivered.scheduledAt });
  }
  await onBookingCreated({
    organizationId,
    bookingId: delivered.id,
    contactId,
    scheduledAt: delivered.scheduledAt,
    isTest,
    linkContext: rules ? await bookingLinkContextFor(delivered) : null,
  });

  // Aviso al equipo solo cuando la agenda el agente de IA: la cita que agenda una
  // persona del equipo ya la conoce quien la agendó (y las de prueba no cuentan).
  if (source === "ai" && !isTest) {
    await notify(organizationId, {
      title: "Cita agendada por el agente",
      message: `${contactName} · ${labelInTz(startUtc, settings.timezone)}`,
      category: "cita",
      link: bookingLink(startUtc, settings.timezone, delivered.id),
    });
  }
  // Una reserva por enlace nadie del equipo la agendó: se avisa siempre (las de prueba no cuentan).
  if (source === "booking_link" && !isTest) {
    await notify(organizationId, {
      title: "Nueva reserva por enlace",
      message: `${contactName} · ${labelInTz(startUtc, settings.timezone)}`,
      category: "cita",
      link: bookingLink(startUtc, settings.timezone, delivered.id),
    }).catch((err) => console.warn(`[agenda] no pude avisar la reserva por enlace: ${err}`));
  }

  return {
    booking: delivered,
    meetingLink: delivered.meetingLink,
    linkPending: delivered.linkPending,
    label: labelInTz(startUtc, settings.timezone),
  };
}

/**
 * D6 — El contacto ya tiene cita. Mismo instante → es un reintento: se devuelve la cita que ya existe como si se
 * acabara de crear (sin avisos ni efectos nuevos) y se limpia la oferta. Otro horario → `already_booked`.
 */
async function resolverDuplicado(
  veredicto: Exclude<VeredictoDuplicado, { tipo: "libre" }>,
  previas: BookingRow[],
  settings: CalendarSettings,
  organizationId: string,
  conversationId?: string | null
): Promise<BookingResult> {
  const row = previas.find((b) => b.id === veredicto.cita.id)!;
  const label = labelInTz(row.scheduledAt.toISOString(), settings.timezone);
  if (veredicto.tipo === "otra_cita") {
    throw new BookingError("already_booked", "Este contacto ya tiene una cita vigente", [], {
      bookingId: row.id,
      startUtc: row.scheduledAt.toISOString(),
      label,
    });
  }
  if (conversationId) await clearOffers(organizationId, conversationId).catch(() => {});
  return { booking: row, meetingLink: row.meetingLink, linkPending: row.linkPending, label };
}

/** A dónde lleva el aviso de una cita: la agenda de ese día, con la cita abierta. */
function bookingLink(startUtc: string | Date, timezone: string, bookingId: string): string {
  const day = dayIsoInTz(new Date(startUtc), timezone);
  return `/citas?pestana=sillas&fecha=${day}&cita=${bookingId}`;
}

/**
 * Cuántas citas vigentes caen dentro de un tramo: al bloquear un día completo no se cancela nada a escondidas, pero
 * quien bloquea tiene que saber que esas citas siguen en pie.
 */
async function countActiveSessionsIn(
  organizationId: string,
  startMs: number,
  endMs: number,
  /** Solo las de este profesional (un día libre de una persona no afecta las citas de las demás). */
  staffId?: string | null
): Promise<number> {
  const rows = await getDb()
    .select({ scheduledAt: schema.booking.scheduledAt, durationMinutes: schema.booking.durationMinutes })
    .from(schema.booking)
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        and(
          eq(schema.booking.kind, "session"),
          eq(schema.booking.status, "agendada"),
          eq(schema.booking.isTest, false),
          ...(staffId ? [eq(schema.booking.staffId, staffId)] : []),
          gte(schema.booking.scheduledAt, new Date(startMs - 24 * 3_600_000)),
          lte(schema.booking.scheduledAt, new Date(endMs))
        )
      )
    );
  return rows.filter((r) => {
    const s = r.scheduledAt.getTime();
    return s < endMs && s + r.durationMinutes * 60_000 > startMs;
  }).length;
}

/**
 * Bloquea un tramo de la agenda. Con `day` (AAAA-MM-DD del negocio) bloquea el DÍA COMPLETO (de su medianoche a la
 * siguiente): no se ofrece ni se acepta ninguna hora de ese día —ni agendando, ni moviendo una cita a él— hasta que
 * se quite el bloqueo. Devuelve además cuántas citas vigentes ya había ese día (siguen agendadas).
 */
export async function createBlock(input: {
  organizationId: string;
  startUtc?: string;
  durationMinutes?: number;
  /** Día completo del negocio; ignora `startUtc` y `durationMinutes`. */
  day?: string;
  notes?: string | null;
  /**
   * Un día libre o bloqueo de UNA persona: el motor solo le quita los cupos a ella (`staffBusy`); el resto del equipo
   * sigue atendiendo. Sin él, el bloqueo es de todo el negocio. Debe ser un profesional activo de la organización.
   */
  staffId?: string | null;
}): Promise<BookingRow & { affectedSessions: number }> {
  if (input.staffId && !(await isActiveStaff(getDb(), input.organizationId, input.staffId))) {
    throw new BookingError("invalid", "Ese profesional no existe o está inactivo");
  }
  let startUtc = input.startUtc;
  let durationMinutes = input.durationMinutes;
  if (input.day) {
    const { timezone } = await getSettings(input.organizationId);
    const whole = fullDayBlock(input.day, timezone);
    if (!whole) throw new BookingError("invalid", "Ese día no existe");
    startUtc = whole.startUtc;
    durationMinutes = whole.durationMinutes;
  }
  if (!startUtc || Number.isNaN(Date.parse(startUtc)) || !durationMinutes || durationMinutes < 1) {
    throw new BookingError("invalid", "Instante inválido");
  }
  const startMs = Date.parse(startUtc);
  const db = getDb();
  try {
    const inserted = await db
      .insert(schema.booking)
      .values({
        id: newId("booking"),
        organizationId: input.organizationId,
        kind: "block",
        source: "manual",
        staffId: input.staffId ?? null,
        scheduledAt: new Date(startMs),
        durationMinutes,
        notes: input.notes ?? null,
      })
      .returning();
    const block = inserted[0]!;
    publish(input.organizationId, {
      type: "booking.updated",
      data: { bookingId: block.id },
    });
    const affectedSessions = input.day
      ? await countActiveSessionsIn(input.organizationId, startMs, startMs + durationMinutes * 60_000, input.staffId)
      : 0;
    return { ...block, affectedSessions };
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new BookingError(
        "slot_taken",
        input.day ? "Ese día ya está bloqueado o tiene algo a la medianoche." : "Ese horario ya está ocupado"
      );
    }
    throw err;
  }
}

export async function rescheduleBooking(input: {
  organizationId: string;
  bookingId: string;
  startUtc: string;
  /** Con quién, si se pide a alguien concreto; sin él se conserva el profesional si sigue libre. */
  staffId?: string | null;
  now?: Date;
  /** D3 — La mueve el agente de IA: suma una reprogramación (`booking.agent_reschedules`) en el mismo UPDATE. */
  byAgent?: boolean;
  /**
   * La mueve el equipo desde el panel: sin aviso mínimo, sin cambiarle el profesional a escondidas (si quien la
   * tiene no puede a esa hora, se rechaza) y explicando el motivo del rechazo.
   */
  manual?: boolean;
  /**
   * Paso 3 — Una cita por enlace movida con las reglas de SU tipo de evento (aviso mínimo, ventana, respiro y tope
   * diario del evento), como lo hace el cliente desde su enlace de gestión.
   */
  eventRules?: EventBookingRules;
  /** Quién la mueve, para el historial (por defecto: el equipo, o el sistema si la mueve el agente). */
  actor?: ChangeActor;
}): Promise<BookingResult> {
  const db = getDb();
  const booking = await getOwnBooking(input.organizationId, input.bookingId);
  assertNotExternal(booking);
  if (booking.status === "cancelada") {
    throw new BookingError("invalid", "La cita está cancelada");
  }
  if (booking.status === "pendiente_pago") {
    throw new BookingError("not_allowed", "La reserva espera su pago: confirma el pago antes de moverla.");
  }
  if (booking.kind === "session" && (booking.status === "realizada" || booking.status === "no_show")) {
    throw new BookingError("not_allowed", "Solo se puede reprogramar una cita agendada.");
  }

  const loaded = await getSettings(input.organizationId);
  const rules = input.eventRules;
  if (rules && booking.eventTypeId !== rules.eventTypeId) {
    throw new BookingError("invalid", "La cita no pertenece a ese tipo de evento");
  }
  if (rules && !withinAdvanceWindow(new Date(input.startUtc), input.now ?? new Date(), loaded.timezone, rules.maxAdvanceDays)) {
    throw new BookingError("invalid", "Ese día queda fuera de los días que se pueden reservar");
  }
  const settings = input.manual
    ? { ...loaded, minNoticeHours: 0 }
    : rules
      ? withEventRules(loaded, rules)
      : loaded;
  const keepStaff =
    input.manual && !input.staffId && booking.kind === "session" && booking.staffId
      ? (await isActiveStaff(db, input.organizationId, booking.staffId))
        ? booking.staffId
        : null
      : null;
  // Con quién se exige que quede: quien se pidió o, moviendo a mano, quien ya la tiene.
  const wanted = input.staffId ?? keepStaff;
  // Moviendo a mano, cambiar solo de profesional no es reprogramar: se conservan la confirmación y los avisos.
  let timeChanged = true;
  let rejection: string | null = null;
  const base: SlotTarget = {
    durationMinutes: booking.durationMinutes,
    serviceId: booking.serviceId,
    comboId: booking.comboId,
    // El respiro propio del tipo de evento (el del negocio siempre se respeta como mínimo).
    ...(rules && { bufferBeforeMinutes: rules.bufferBeforeMinutes, bufferAfterMinutes: rules.bufferAfterMinutes }),
  };
  let dayFull = false;

  const outcome = await db.transaction(async (tx) => {
    await lockAgenda(tx, input.organizationId);
    // excludeBookingId: la propia cita no debe bloquearse a sí misma.
    const find = (target: SlotTarget) =>
      findSlot(input.organizationId, input.startUtc, {
        ...base,
        ...target,
        excludeBookingId: booking.id,
        now: input.now,
        settings,
        db: tx,
      });

    let slot: Awaited<ReturnType<typeof findSlot>> = null;
    let candidates: (string | null)[] = [booking.staffId];
    if (booking.kind === "block") {
      slot = await find({});
    } else {
      // Primero, quien se pidió o quien ya la tenía (si ya era suya, vale aunque no reciba citas nuevas).
      const preferred = input.staffId ?? booking.staffId;
      if (preferred) {
        // A mano vale también quien tiene «Recibe citas» apagado.
        slot = await find({
          staffId: preferred,
          allowExcludedStaff: input.manual || !input.staffId || preferred === booking.staffId,
        });
        if (slot) candidates = [preferred];
      }
      // Si no se pidió a nadie en concreto y quien la tenía ya no puede, cualquiera libre.
      if (!slot && !input.staffId && !keepStaff) {
        slot = await find({});
        if (slot) candidates = slot.staffIds.length > 0 ? slot.staffIds : [null];
      }
    }
    if (!slot) {
      if (input.manual) {
        const why = await explainSlot(input.organizationId, Date.parse(input.startUtc), {
          ...base,
          staffId: wanted,
          allowExcludedStaff: !!wanted,
          excludeBookingId: booking.id,
          itemName: "Esta cita",
          now: input.now,
          settings,
          db: tx,
        });
        rejection = why?.message ?? null;
      }
      return { slot: null, next: null };
    }

    timeChanged = !input.manual || Date.parse(slot.startUtc) !== booking.scheduledAt.getTime();
    // Tope diario del evento, con el candado puesto y sin contar a la propia cita (moverla dentro del mismo día no suma).
    if (rules?.dailyBookingLimit != null) {
      const taken = await countEventBookingsOnDay(tx, input.organizationId, rules.eventTypeId, slot.startUtc, settings.timezone, booking.id, input.now ?? new Date());
      if (taken >= rules.dailyBookingLimit) {
        dayFull = true;
        return { slot: null, next: null };
      }
    }
    for (const staffId of candidates) {
      try {
        const next = await tx.transaction(async (sp) => {
          const updated = await sp
            .update(schema.booking)
            // Reprogramar limpia la confirmación: la hora nueva hay que confirmarla de nuevo.
            .set({
              scheduledAt: new Date(slot.startUtc),
              ...(booking.kind === "session" && { staffId }),
              ...(timeChanged && { confirmedAt: null }),
              // Mejora 1: la hora nueva ya se validó libre (también de lo ocupado en Google).
              googleConflictStart: null,
              googleConflictEnd: null,
              ...(input.byAgent && { agentReschedules: sql`${schema.booking.agentReschedules} + 1` }),
              updatedAt: new Date(),
            })
            .where(eq(schema.booking.id, booking.id))
            .returning();
          return updated[0]!;
        });
        return { slot, next };
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    return { slot, next: null };
  });

  if (dayFull) {
    throw new BookingError("day_full", "Ese día ya no tiene lugares disponibles");
  }
  if (!outcome.slot) {
    throw new BookingError("slot_taken", rejection ?? "Ese horario ya no está disponible");
  }
  if (!outcome.next) {
    throw new BookingError("slot_taken", "Ese horario acaba de ocuparse");
  }
  const slot = outcome.slot;
  const next: BookingRow = outcome.next;

  // Mover la reunión en el proveedor conserva el enlace: es la MISMA reunión,
  // en otra hora. Un fallo aquí no deshace nada — el enlace anterior sigue
  // sirviendo en la práctica.
  if (timeChanged) {
    await withConnector(next, settings, async (conn, externalRef) => {
      await conn.updateMeeting(externalRef, {
        startUtc: slot.startUtc,
        durationMinutes: next.durationMinutes,
        timezone: settings.timezone,
      });
    });
  }
  await requestCalendarSync(input.organizationId, next.id);

  publish(input.organizationId, {
    type: "booking.updated",
    data: { bookingId: next.id },
  });

  // Automatizaciones: lo pendiente estaba anclado a la hora vieja; se cancela y el flujo se rearma con la
  // hora nueva. Nunca lanza.
  if (next.kind === "session" && timeChanged) {
    // Paso 3: una cita por enlace deja constancia del cambio y rearma sus mensajes con la hora nueva.
    if (next.eventTypeId) {
      await logBookingChange({
        organizationId: input.organizationId,
        bookingId: next.id,
        kind: "rescheduled",
        actor: input.actor ?? (input.byAgent ? "system" : "team"),
        fromAt: booking.scheduledAt,
        toAt: next.scheduledAt,
      });
    }
    await onBookingRescheduled({
      organizationId: input.organizationId,
      bookingId: next.id,
      contactId: next.contactId,
      scheduledAt: next.scheduledAt,
      isTest: next.isTest,
      linkContext: next.eventTypeId ? await bookingLinkContextFor(next) : null,
    });
  }
  return {
    booking: next,
    meetingLink: next.meetingLink,
    linkPending: next.linkPending,
    label: labelInTz(slot.startUtc, settings.timezone),
  };
}

/**
 * Reprograma la PRÓXIMA cita activa de la conversación. Es el camino del
 * agente: mover una cita no debería obligar a pausar la IA y pasarle el
 * problema a un humano.
 */
export async function rescheduleForConversation(input: {
  organizationId: string;
  conversationId: string;
  startUtc: string;
  now?: Date;
}): Promise<BookingResult> {
  const db = getDb();
  const now = input.now ?? new Date();

  const convRows = await db
    .select({ contactId: schema.conversation.contactId })
    .from(schema.conversation)
    .where(
      scoped(
        schema.conversation.organizationId,
        input.organizationId,
        eq(schema.conversation.id, input.conversationId)
      )
    )
    .limit(1);
  const conv = convRows[0];
  if (!conv) throw new BookingError("not_found", "Conversación no encontrada");

  // Mismas reglas que al crear: el instante nuevo tiene que haberse ofrecido.
  const offers = await getOffers(input.organizationId, input.conversationId);
  if (!findOffered(offers, input.startUtc)) {
    throw new BookingError(
      "slot_not_offered",
      "Ese horario no se ofreció en esta conversación",
      offers
    );
  }

  const rows = await db
    .select()
    .from(schema.booking)
    .where(
      scoped(
        schema.booking.organizationId,
        input.organizationId,
        and(
          eq(schema.booking.contactId, conv.contactId),
          eq(schema.booking.kind, "session"),
          eq(schema.booking.status, "agendada"),
          gte(schema.booking.scheduledAt, now)
        )
      )
    )
    .orderBy(asc(schema.booking.scheduledAt))
    .limit(1);

  const target = rows[0];
  if (!target) {
    throw new BookingError("not_found", "No hay una cita activa que mover");
  }

  const result = await rescheduleBooking({
    organizationId: input.organizationId,
    bookingId: target.id,
    startUtc: input.startUtc,
    now: input.now,
  });
  await clearOffers(input.organizationId, input.conversationId).catch(() => {});
  return result;
}

/**
 * Reprogramar PARA EL AGENTE DE IA (`reschedule_booking`). Más estricta que `rescheduleForConversation` (la del bot
 * externo, que no cambia):
 *  - el contacto tiene que tener EXACTAMENTE una cita vigente: sin ninguna → `not_found`; dos o más →
 *    `ambiguous_booking` (D6: lo decide una persona);
 *  - pedir el instante en que la cita ya está es un reintento: se devuelve tal cual, sin contarla (idempotente);
 *  - el agente mueve la misma cita como máximo `MAX_REPROGRAMACIONES_AGENTE` veces (D3): después, `reschedule_limit`;
 *  - el instante tiene que ser uno de los ofrecidos a ESTA conversación y la oferta tiene que haberse calculado para
 *    esta cita (mismo servicio u oferta y duración): si no, `slot_not_offered` y se re-ofrece;
 *  - el hueco se vuelve a validar al mover (`rescheduleBooking`: duración real, profesional, índice único).
 */
export async function rescheduleForAgent(input: {
  organizationId: string;
  conversationId: string;
  startUtc: string;
  now?: Date;
}): Promise<BookingResult> {
  const db = getDb();
  const now = input.now ?? new Date();
  if (Number.isNaN(Date.parse(input.startUtc))) throw new BookingError("invalid", "Instante inválido");

  const convRows = await db
    .select({ contactId: schema.conversation.contactId, isTest: schema.conversation.isTest })
    .from(schema.conversation)
    .where(
      scoped(
        schema.conversation.organizationId,
        input.organizationId,
        eq(schema.conversation.id, input.conversationId)
      )
    )
    .limit(1);
  const conv = convRows[0];
  if (!conv) throw new BookingError("not_found", "Conversación no encontrada");

  const rows = await citasDelContacto(db, input.organizationId, conv.contactId, now, conv.isTest);
  const veredicto = decidirReprogramar(rows, now, conv.isTest);
  if (veredicto.tipo === "sin_cita") throw new BookingError("not_found", "No hay una cita vigente que mover");
  if (veredicto.tipo === "ambigua") {
    throw new BookingError("ambiguous_booking", "Hay más de una cita vigente: lo decide una persona");
  }
  const actual = rows.find((b) => b.id === veredicto.cita.id)!;
  const settings = await getSettings(input.organizationId);

  // Reintento: ya está en ese instante.
  if (actual.scheduledAt.getTime() === Date.parse(input.startUtc)) {
    await clearOffers(input.organizationId, input.conversationId).catch(() => {});
    return {
      booking: actual,
      meetingLink: actual.meetingLink,
      linkPending: actual.linkPending,
      label: labelInTz(actual.scheduledAt.toISOString(), settings.timezone),
    };
  }
  if (veredicto.tipo === "limite") {
    throw new BookingError("reschedule_limit", "El agente ya movió esta cita el máximo de veces");
  }

  const offers = await getOffers(input.organizationId, input.conversationId, now);
  const offered = findOffered(offers, input.startUtc);
  if (!offered) {
    throw new BookingError("slot_not_offered", "Ese horario no se ofreció en esta conversación", offers);
  }
  const ofrecida = offerTargetOf(offered);
  if (!ofertaSirveParaCita(ofrecida, actual)) {
    throw new BookingError("slot_not_offered", "Ese horario se ofreció para otra cita", offers);
  }

  const result = await rescheduleBooking({
    organizationId: input.organizationId,
    bookingId: actual.id,
    startUtc: input.startUtc,
    // Con quién se ofreció, si se pidió; si no, se conserva quien la tenía (o cualquiera libre).
    staffId: ofrecida?.staffId ?? null,
    now: input.now,
    byAgent: true,
  });
  await clearOffers(input.organizationId, input.conversationId).catch(() => {});

  // Como al agendar: el equipo se entera de lo que mueve el agente (las pruebas no cuentan).
  if (!conv.isTest) {
    const nombre = await getContactName(input.organizationId, conv.contactId);
    await notify(input.organizationId, {
      title: "Cita reprogramada por el agente",
      message: `${nombre} · de ${labelInTz(actual.scheduledAt.toISOString(), settings.timezone)} a ${result.label}`,
      category: "cita",
      link: bookingLink(result.booking.scheduledAt, settings.timezone, result.booking.id),
    });
  }
  return result;
}

/** Idempotente: cancelar una cita ya cancelada no falla ni cambia nada. */
export async function cancelBooking(input: {
  organizationId: string;
  bookingId: string;
  /** Quién cancela, para el historial de una cita por enlace (por defecto: el equipo). */
  actor?: ChangeActor;
}): Promise<void> {
  const db = getDb();
  const booking = await getOwnBooking(input.organizationId, input.bookingId);
  assertNotExternal(booking);
  if (booking.status === "cancelada") return;
  // Una cita ya atendida o cobrada es historial (y su venta sigue en Caja): no se cancela.
  if (booking.kind === "session") {
    if (booking.status === "realizada") {
      throw new BookingError("not_allowed", "Esta cita ya se realizó: no se puede cancelar.");
    }
    const [sale] = await db
      .select({ id: schema.serviceSale.id })
      .from(schema.serviceSale)
      .where(
        scoped(schema.serviceSale.organizationId, input.organizationId, eq(schema.serviceSale.bookingId, booking.id))
      )
      .limit(1);
    if (sale) throw new BookingError("not_allowed", "Esta cita ya está cobrada: no se puede cancelar.");
  }

  const wasAwaitingPayment = booking.status === "pendiente_pago";
  await db
    .update(schema.booking)
    .set({ status: "cancelada", holdExpiresAt: null, updatedAt: new Date() })
    .where(eq(schema.booking.id, booking.id));
  // Paso 4: cancelar una reserva que esperaba su pago cierra también su cobro (el hueco ya quedó libre).
  if (wasAwaitingPayment) {
    await db
      .update(schema.bookingPayment)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(
        scoped(
          schema.bookingPayment.organizationId,
          input.organizationId,
          and(eq(schema.bookingPayment.bookingId, booking.id), eq(schema.bookingPayment.status, "pending"))
        )
      );
  }

  const settings = await getSettings(input.organizationId);
  await withConnector(booking, settings, async (conn, externalRef) => {
    await conn.deleteMeeting(externalRef);
  });
  await requestCalendarSync(input.organizationId, booking.id);
  if (booking.eventTypeId) {
    await logBookingChange({
      organizationId: input.organizationId,
      bookingId: booking.id,
      kind: "cancelled",
      actor: input.actor ?? "team",
      fromAt: booking.scheduledAt,
    });
  }

  publish(input.organizationId, {
    type: "booking.updated",
    data: { bookingId: booking.id },
  });

  // Automatizaciones: una cita cancelada ya no recibe recordatorios. Nunca lanza.
  await onBookingClosed({ organizationId: input.organizationId, bookingId: booking.id }, "booking_cancelled");
}

export async function markBookingStatus(input: {
  organizationId: string;
  bookingId: string;
  status: "realizada" | "no_show";
}): Promise<void> {
  const db = getDb();
  const booking = await getOwnBooking(input.organizationId, input.bookingId);
  assertNotExternal(booking);
  if (booking.status === "pendiente_pago") {
    throw new BookingError("not_allowed", "La reserva espera su pago: confírmalo (o libera el hueco) antes de marcarla.");
  }
  try {
    await db
      .update(schema.booking)
      .set({ status: input.status, updatedAt: new Date() })
      .where(eq(schema.booking.id, booking.id));
  } catch (err) {
    // Reactivar a `realizada` un instante que otra cita ya ocupa.
    if (isUniqueViolation(err)) {
      throw new BookingError("slot_taken", "Ese horario ya está ocupado");
    }
    throw err;
  }
  // El evento lleva el resultado en el título («[Realizada]», «[No asistió]»).
  await requestCalendarSync(input.organizationId, booking.id);
  publish(input.organizationId, {
    type: "booking.updated",
    data: { bookingId: booking.id },
  });

  // Automatizaciones (nunca lanzan): «no asistió» cancela los recordatorios pendientes y arranca los flujos
  // de no-show; «realizada» solo cancela lo pendiente.
  if (booking.kind === "session") {
    if (input.status === "no_show") {
      await onBookingNoShow({
        organizationId: input.organizationId,
        bookingId: booking.id,
        contactId: booking.contactId,
        scheduledAt: booking.scheduledAt,
        isTest: booking.isTest,
      });
    } else {
      // «Realizada»: cancela los recordatorios que quedaban y arranca los flujos de «Cita realizada» (una vez por cita).
      await onBookingCompleted({
        organizationId: input.organizationId,
        bookingId: booking.id,
        contactId: booking.contactId,
        scheduledAt: booking.scheduledAt,
        isTest: booking.isTest,
      });
    }
  }
}

/**
 * Confirma la asistencia a una cita. La usan la agenda (botón «Confirmar asistencia», para quien confirmó
 * por llamada o en persona) y, en la Fase 4, el paso `wait_reply` cuando el cliente confirma por WhatsApp.
 *
 * Idempotente: confirmar una cita ya confirmada no falla ni vuelve a disparar el flujo. La actualización es
 * condicional (`confirmed_at is null`), así que dos confirmaciones simultáneas disparan UNA vez.
 */
export async function confirmBooking(input: {
  organizationId: string;
  bookingId: string;
}): Promise<{ confirmedAt: Date; alreadyConfirmed: boolean }> {
  const db = getDb();
  const booking = await getOwnBooking(input.organizationId, input.bookingId);
  if (booking.kind !== "session") {
    throw new BookingError("invalid", "Un bloqueo no se confirma");
  }
  if (booking.status !== "agendada") {
    throw new BookingError("invalid", "Solo se puede confirmar una cita agendada");
  }
  if (booking.confirmedAt) return { confirmedAt: booking.confirmedAt, alreadyConfirmed: true };

  const now = new Date();
  const updated = await db
    .update(schema.booking)
    .set({ confirmedAt: now, updatedAt: now })
    .where(
      and(
        eq(schema.booking.id, booking.id),
        eq(schema.booking.organizationId, input.organizationId),
        eq(schema.booking.status, "agendada"),
        isNull(schema.booking.confirmedAt)
      )
    )
    .returning({ id: schema.booking.id });
  if (updated.length === 0) {
    // Otra confirmación (o una cancelación) se adelantó: lo que quedó guardado manda.
    const again = await getOwnBooking(input.organizationId, input.bookingId);
    if (again.status !== "agendada") throw new BookingError("invalid", "Solo se puede confirmar una cita agendada");
    return { confirmedAt: again.confirmedAt ?? now, alreadyConfirmed: true };
  }

  publish(input.organizationId, {
    type: "booking.updated",
    data: { bookingId: booking.id },
  });
  await onBookingConfirmed({
    organizationId: input.organizationId,
    bookingId: booking.id,
    contactId: booking.contactId,
    scheduledAt: booking.scheduledAt,
    isTest: booking.isTest,
  });
  // El evento muestra «✓» en el título y «Asistencia confirmada» en la descripción.
  await requestCalendarSync(input.organizationId, input.bookingId);
  return { confirmedAt: now, alreadyConfirmed: false };
}

/**
 * Reintenta la entrega de una cita que quedó sin enlace porque el proveedor
 * falló. Habla con el conector con el que NACIÓ la cita, no con el activo.
 *
 * Sin esto, un hipo del proveedor sería una pérdida silenciosa que nadie
 * repara — que es exactamente lo que pasa hoy en el fork.
 */
export async function retryMeetingLink(input: {
  organizationId: string;
  bookingId: string;
}): Promise<BookingResult> {
  const booking = await getOwnBooking(input.organizationId, input.bookingId);
  if (!booking.linkPending) {
    throw new BookingError("invalid", "Esta cita no tiene un enlace pendiente");
  }
  const settings = await getSettings(input.organizationId);
  const contactName = booking.contactId
    ? await getContactName(input.organizationId, booking.contactId)
    : "";
  const delivered = await deliverMeeting(booking, settings, contactName);
  // El enlace nuevo va en la descripción del evento.
  await requestCalendarSync(input.organizationId, delivered.id);

  publish(input.organizationId, {
    type: "booking.updated",
    data: { bookingId: delivered.id },
  });
  return {
    booking: delivered,
    meetingLink: delivered.meetingLink,
    linkPending: delivered.linkPending,
    label: labelInTz(delivered.scheduledAt.toISOString(), settings.timezone),
  };
}

/**
 * Crea la reunión en el proveedor y la guarda en la cita.
 *
 * SANDBOX: una cita del Laboratorio jamás llega a un conector. La aserción va
 * aquí, ANTES de resolver cuál es, para que valga igual para todos — hoy y
 * para el que agregue un fork mañana.
 */
async function deliverMeeting(
  booking: BookingRow,
  settings: CalendarSettings,
  contactName: string
): Promise<BookingRow> {
  if (booking.isTest) return booking;
  const connectorId = (booking.connector ?? settings.connector) as ConnectorId;

  try {
    const conn = await bindConnector(
      booking.organizationId,
      connectorId,
      settings
    );

    // Si la cita YA tiene reunión, esto es un reintento: se vuelve a leer, no
    // se crea otra. Sin esta rama, reintentar el enlace de un evento de Google
    // dejaría al dueño con dos citas en su calendario.
    const meeting =
      booking.externalRef && conn.refreshMeeting
        ? await conn.refreshMeeting(booking.externalRef)
        : await conn.createMeeting({
            // Privacidad: el título de la reunión (y del evento de Google) lleva el nombre con la inicial
            // del apellido; el calendario del negocio suele estar compartido.
            topic: contactName ? `Cita — ${shortClientName(contactName)}` : "Cita",
            startUtc: booking.scheduledAt.toISOString(),
            durationMinutes: booking.durationMinutes,
            timezone: settings.timezone,
            notes: booking.notes ?? undefined,
            // Llave de idempotencia: Google la usa como id del evento y de la conferencia de Meet.
            bookingId: booking.id,
            organizationId: booking.organizationId,
          });

    // Mejora 2: el evento de Meet nace en el calendario de publicación de ESE momento; se anota para poder
    // moverlo si el negocio cambia de calendario.
    const meetCalendarId =
      connectorId === "google" && meeting.externalId && !booking.calendarEventCalendarId
        ? ((await getGoogleConnectionInfo(booking.organizationId).catch(() => null))?.calendarId ?? null)
        : null;
    // Solo se guarda una dirección web válida: un valor que no lo es (un correo, un texto suelto) no es un enlace.
    const joinUrl = parseMeetingLink(meeting.joinUrl);
    return await persistDelivery(booking.id, {
      externalRef: meeting.externalId ?? booking.externalRef,
      ...(meetCalendarId ? { calendarEventCalendarId: meetCalendarId } : {}),
      meetingLink: joinUrl,
      // Un conector que promete enlace por cita y no lo trajo todavía deja la
      // cita "sin enlace" — reintentable. `enlace-fijo` sin sala configurada,
      // en cambio, no tiene nada pendiente: simplemente no hay enlace.
      linkPending: CONNECTOR_META[connectorId].perBookingLink && !joinUrl,
    });
  } catch (err) {
    console.warn(
      `[agenda] el conector ${connectorId} no pudo entregar la reunión: ${err}`
    );
    if (err instanceof ConnectorError && err.isAuthError) {
      await markConnectorAuthError(booking.organizationId, connectorId).catch(
        () => {}
      );
    }
    // La cita ya existe y se queda: el enlace es lo único que falta. Se
    // conserva la referencia externa si ya la había, para que el reintento
    // sepa que no debe crear otra reunión.
    return await persistDelivery(booking.id, {
      externalRef: booking.externalRef,
      meetingLink: null,
      linkPending: true,
    });
  }
}

async function persistDelivery(
  bookingId: string,
  values: {
    externalRef: string | null;
    meetingLink: string | null;
    linkPending: boolean;
    calendarEventCalendarId?: string;
  }
): Promise<BookingRow> {
  const db = getDb();
  const rows = await db
    .update(schema.booking)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(schema.booking.id, bookingId))
    .returning();
  return rows[0]!;
}

/**
 * Corre un efecto sobre el proveedor de una cita ya creada (mover, borrar).
 * Best-effort y con el mismo guardarraíl de sandbox. Sin `external_ref` no hay
 * nada que mover: el conector no generó reunión (p. ej. el enlace fijo).
 */
async function withConnector(
  booking: BookingRow,
  settings: CalendarSettings,
  run: (
    conn: Awaited<ReturnType<typeof bindConnector>>,
    externalRef: string
  ) => Promise<void>
): Promise<void> {
  if (booking.isTest || !booking.externalRef) return;
  const connectorId = (booking.connector ?? settings.connector) as ConnectorId;
  try {
    const conn = await bindConnector(
      booking.organizationId,
      connectorId,
      settings
    );
    await run(conn, booking.externalRef);
  } catch (err) {
    console.warn(`[agenda] efecto en ${connectorId} falló: ${err}`);
    if (err instanceof ConnectorError && err.isAuthError) {
      await markConnectorAuthError(booking.organizationId, connectorId).catch(
        () => {}
      );
    }
  }
}

/**
 * Alternativas frescas para re-ofrecer. Si hay conversación, quedan
 * REGISTRADAS como su nueva oferta: el cliente puede aceptar una de inmediato
 * y la validación seguirá siendo válida.
 */
async function refreshOffer(
  organizationId: string,
  conversationId: string | null | undefined,
  opts: { now?: Date; target?: SlotTarget }
): Promise<OfferedSlot[]> {
  let fresh: AvailableSlot[] = [];
  try {
    // Las alternativas son para la MISMA cita: su duración, su servicio y, si se pidió, su profesional.
    const { allowExcludedStaff: _manual, ...target } = opts.target ?? {};
    fresh = (await computeAvailability(organizationId, { ...target, now: opts.now })).slice(
      0,
      FRESH_ALTERNATIVES
    );
  } catch (err) {
    console.warn(`[agenda] no pude calcular alternativas: ${err}`);
    return [];
  }
  const offers: OfferedSlot[] = fresh.map((s) => ({
    startUtc: s.startUtc,
    label: s.label,
  }));
  if (conversationId && offers.length > 0) {
    const t = opts.target;
    const target = t
      ? {
          serviceId: t.serviceId ?? null,
          comboId: t.comboId ?? null,
          durationMinutes: t.durationMinutes ?? null,
          staffId: t.staffId ?? null,
        }
      : null;
    await replaceOffers(organizationId, conversationId, offers, target).catch((err) => {
      console.warn(`[agenda] no pude registrar la nueva oferta: ${err}`);
    });
  }
  return offers;
}

/**
 * Paso 4 — Lo ocupado que se trajo de Google Calendar es un REFLEJO: se mueve o se quita en Google y la
 * próxima lectura lo actualiza. Si se pudiera quitar aquí, la siguiente lectura lo volvería a poner.
 */
function assertNotExternal(booking: BookingRow): void {
  if (booking.busySource === "google") {
    throw new BookingError(
      "external_block",
      "Este bloqueo viene de tu Google Calendar: muévelo o bórralo allí y Vocero lo actualizará solo."
    );
  }
}

async function getOwnBooking(
  organizationId: string,
  bookingId: string
): Promise<BookingRow> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.booking)
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        eq(schema.booking.id, bookingId)
      )
    )
    .limit(1);
  if (!rows[0]) throw new BookingError("not_found", "Cita no encontrada");
  return rows[0];
}

export async function getContactName(
  organizationId: string,
  contactId: string
): Promise<string> {
  const db = getDb();
  const rows = await db
    .select({ name: schema.contact.name })
    .from(schema.contact)
    .where(
      scoped(
        schema.contact.organizationId,
        organizationId,
        eq(schema.contact.id, contactId)
      )
    )
    .limit(1);
  return rows[0]?.name ?? "";
}

/**
 * Enlaces de reserva — cuántas citas vigentes de UN tipo de evento caen en el DÍA (del negocio) del instante dado.
 * Las canceladas y las no asistidas liberan su lugar; las de prueba no cuentan. Se llama con el candado de la agenda.
 */
export async function countEventBookingsOnDay(
  db: Pick<ReturnType<typeof getDb>, "select">,
  organizationId: string,
  eventTypeId: string,
  instantUtc: string,
  timezone: string,
  /** Una cita que no se cuenta (la que se está moviendo). */
  excludeBookingId?: string,
  /** «Ahora», para saber si una retención de pago sigue vigente. */
  now: Date = new Date()
): Promise<number> {
  const day = dayIsoInTz(new Date(instantUtc), timezone);
  const from = zonedWallClockToUtc(day, "00:00", timezone);
  const to = zonedWallClockToUtc(addDaysISO(day, 1), "00:00", timezone);
  if (!from || !to) return 0;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.booking)
    .where(
      scoped(
        schema.booking.organizationId,
        organizationId,
        and(
          eq(schema.booking.eventTypeId, eventTypeId),
          eq(schema.booking.kind, "session"),
          eq(schema.booking.isTest, false),
          // Paso 4: una reserva esperando su pago (con la retención vigente) también cuenta contra el tope.
          or(
            inArray(schema.booking.status, ["agendada", "realizada"]),
            and(eq(schema.booking.status, "pendiente_pago"), gt(schema.booking.holdExpiresAt, now))
          ),
          gte(schema.booking.scheduledAt, from),
          lt(schema.booking.scheduledAt, to),
          excludeBookingId ? ne(schema.booking.id, excludeBookingId) : undefined
        )
      )
    );
  return row?.n ?? 0;
}

/**
 * El candado de la agenda de UN negocio, hasta el final de la transacción: las reservas y los cambios de hora
 * del mismo negocio pasan en fila (milisegundos), los de negocios distintos no se esperan.
 */
export async function lockAgenda(
  tx: Pick<ReturnType<typeof getDb>, "execute">,
  organizationId: string
): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agenda:${organizationId}`}))`);
}

/**
 * Una cita NUEVA solo se agenda con un servicio u oferta de este negocio que se siga ofreciendo: activo y, si es
 * servicio, ni archivado (0104) ni el comodín «Otro». Sin servicio ni oferta no hay nada que validar.
 */
async function assertBookableItem(
  organizationId: string,
  item: { serviceId?: string | null; comboId?: string | null }
): Promise<void> {
  const db = getDb();
  if (item.serviceId) {
    const [row] = await db
      .select({ active: schema.service.active, deletedAt: schema.service.deletedAt, isOther: schema.service.isOther })
      .from(schema.service)
      .where(scoped(schema.service.organizationId, organizationId, eq(schema.service.id, item.serviceId)))
      .limit(1);
    if (!row || row.isOther) throw new BookingError("invalid", "Ese servicio no existe.");
    if (row.deletedAt) throw new BookingError("invalid", "Ese servicio fue eliminado y ya no se puede agendar.");
    if (!row.active) throw new BookingError("invalid", "Ese servicio está desactivado y no se puede agendar.");
  } else if (item.comboId) {
    const [row] = await db
      .select({ active: schema.combo.active })
      .from(schema.combo)
      .where(scoped(schema.combo.organizationId, organizationId, eq(schema.combo.id, item.comboId)))
      .limit(1);
    if (!row) throw new BookingError("invalid", "Esa oferta no existe.");
    if (!row.active) throw new BookingError("invalid", "Esa oferta está desactivada y no se puede agendar.");
  }
}

/** Citas que ocupan agenda de verdad. */
export const ACTIVE_STATUSES = ["agendada", "realizada"] as const;

/** 23505 = unique_violation de Postgres. */
function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  if (code === "23505") return true;
  // Drizzle envuelve el error del driver: el código real viaja en `cause`.
  const cause = (err as { cause?: unknown }).cause;
  return (
    typeof cause === "object" &&
    cause !== null &&
    (cause as { code?: unknown }).code === "23505"
  );
}
