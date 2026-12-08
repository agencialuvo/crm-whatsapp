import { eq } from "drizzle-orm";
import { computeAvailability, resolveSlotTarget } from "@/server/agenda/availability";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { decidirReprogramar, ofertaDeOtroObjetivo } from "@/lib/agent/agenda-guard";
import { redactarOferta } from "@/lib/agent/oferta-texto";
import { parseMeetingLink, quitarLineasDeEnlace } from "@/lib/meeting-link";
import { citasDelContacto } from "@/server/agenda/citas-contacto";
import { getSettings } from "@/server/agenda/settings";
import { spreadByDay } from "@/server/agenda/spread";
import { findOffered, getOffers, offerTargetOf, replaceOffers } from "@/server/agenda/offers";
import {
  BookingError,
  createSessionBooking,
  rescheduleForAgent,
} from "@/server/agenda/service";

/**
 * 015 — Lo que el agente incluido puede hacer con la agenda.
 *
 * Vive aquí y no en el pipeline para que el pipeline no aprenda de agendas: el
 * turno pide "ofrece", "reserva" o "reprograma" y recibe el texto que hay que mandar.
 *
 * Regla que atraviesa las operaciones: el modelo NO redacta horarios. Pide
 * ofrecer, y el motor pega las etiquetas reales. Si el modelo inventa un
 * instante al reservar, el motor lo rechaza y se re-ofrece — nunca se agenda
 * algo que el cliente no eligió.
 */

/** Cuántos huecos se le enseñan al cliente en un mensaje. */
const SHOWN = 3;
/** Cuántos se guardan como reservables: el catálogo es más ancho que el menú. */
const OFFERED = 12;

export type AgendaTurn = {
  /** Lo que hay que enviarle al cliente. */
  text: string;
  /** false ⇒ el motor no pudo; el turno sigue, sin agendar. */
  ok: boolean;
  /**
   * true ⇒ después de enviar `text` el turno traspasa a una persona (más de una cita vigente al mover, o la cita ya
   * se movió el máximo de veces). Solo lo piden las rutas de reprogramación.
   */
  handoff?: boolean;
};

const TEXTO_SIN_CITA =
  "No encuentro una cita agendada a tu nombre para moverla. Si quieres, te ofrezco horarios para agendar una nueva.";
const TEXTO_AMBIGUA =
  "Veo más de una cita a tu nombre, así que te paso con una persona del equipo para que te ayude a moverla.";
const TEXTO_LIMITE =
  "Esta cita ya se movió varias veces, así que te paso con una persona del equipo para que te ayude con el cambio.";
const TEXTO_SIN_HUECOS =
  "Por ahora no me quedan horarios libres. Déjame confirmarlo con el equipo y te aviso.";

/** Registra la oferta (TODO el catálogo, no solo lo que se enseña) y arma el texto con las etiquetas reales. */
async function registrarYRedactar(input: {
  organizationId: string;
  conversationId: string;
  intro?: string;
  spread: ReturnType<typeof spreadByDay>;
  target: { serviceId?: string | null; comboId?: string | null; durationMinutes?: number | null; staffId?: string | null };
}): Promise<AgendaTurn> {
  // Se REGISTRA todo el catálogo, no solo lo que se enseña: si el cliente pide
  // otro día, el agente tiene alternativas legítimas que aceptar.
  await replaceOffers(
    input.organizationId,
    input.conversationId,
    input.spread.map((s) => ({ startUtc: s.startUtc, label: s.label })),
    {
      serviceId: input.target.serviceId ?? null,
      comboId: input.target.comboId ?? null,
      durationMinutes: input.target.durationMinutes ?? null,
      staffId: input.target.staffId ?? null,
    }
  );
  const shown = input.spread.slice(0, SHOWN);
  // Un día = una línea, y si el modelo ya escribió horarios en su apertura se quitan: una sola lista, en 12 h.
  return { ok: true, text: redactarOferta({ intro: input.intro, slots: shown }) };
}

export async function offerSlots(input: {
  organizationId: string;
  conversationId: string;
  intro?: string;
  /** El servicio u oferta (del anuncio o el que pidió el cliente): se ofrece solo lo que cabe entero y con quien lo da. */
  serviceId?: string;
  comboId?: string;
  durationMinutes?: number;
  /** Persona específica: solo sus huecos. */
  staffId?: string;
  /** Para MOVER la cita vigente (servicio, oferta y duración salen de esa cita, no de lo que diga el modelo). */
  reschedule?: boolean;
}): Promise<AgendaTurn> {
  if (input.reschedule) return offerRescheduleSlots(input);

  const settings = await getSettings(input.organizationId);
  const now = new Date();
  // Etapa 2.2 — La duración REAL de la cita (la pedida, o la de su servicio u oferta, o la franja estándar): con
  // ella se calculan los huecos y con ella queda guardada la oferta, que es la que se reservará.
  const target = await resolveSlotTarget(getDb(), input.organizationId, {
    serviceId: input.serviceId ?? null,
    comboId: input.comboId ?? null,
    durationMinutes: input.durationMinutes,
    staffId: input.staffId ?? null,
  });
  const all = await computeAvailability(input.organizationId, { settings, now, ...target });
  const spread = spreadByDay(all, {
    timezone: settings.timezone,
    limit: OFFERED,
    perDay: 3,
    now,
  });

  if (spread.length === 0) {
    // Agenda llena no es un error: es una respuesta que el cliente entiende.
    return { ok: false, text: input.intro?.trim() || TEXTO_SIN_HUECOS };
  }
  return registrarYRedactar({
    organizationId: input.organizationId,
    conversationId: input.conversationId,
    intro: input.intro,
    spread,
    target,
  });
}

/**
 * Horarios para MOVER la cita vigente del contacto. El objetivo (servicio u oferta, duración) sale de la cita real y
 * su propio horario cuenta como libre (`excludeBookingId`) pero no se vuelve a ofrecer. Con dos o más citas vigentes,
 * o una ya movida el máximo de veces, no se ofrece nada: traspaso (`handoff`).
 */
async function offerRescheduleSlots(input: {
  organizationId: string;
  conversationId: string;
  intro?: string;
  staffId?: string;
}): Promise<AgendaTurn> {
  const db = getDb();
  const convRows = await db
    .select({ contactId: schema.conversation.contactId, isTest: schema.conversation.isTest })
    .from(schema.conversation)
    .where(
      scoped(schema.conversation.organizationId, input.organizationId, eq(schema.conversation.id, input.conversationId))
    )
    .limit(1);
  const conv = convRows[0];
  if (!conv) return { ok: false, text: TEXTO_SIN_CITA };

  const now = new Date();
  const filas = await citasDelContacto(db, input.organizationId, conv.contactId, now, conv.isTest);
  const veredicto = decidirReprogramar(filas, now, conv.isTest);
  if (veredicto.tipo === "sin_cita") return { ok: false, text: TEXTO_SIN_CITA };
  if (veredicto.tipo === "ambigua") return { ok: false, handoff: true, text: TEXTO_AMBIGUA };
  if (veredicto.tipo === "limite") return { ok: false, handoff: true, text: TEXTO_LIMITE };

  const actual = filas.find((b) => b.id === veredicto.cita.id)!;
  const settings = await getSettings(input.organizationId);
  const target = {
    serviceId: actual.serviceId,
    comboId: actual.comboId,
    durationMinutes: actual.durationMinutes,
    staffId: input.staffId ?? null,
  };
  const all = await computeAvailability(input.organizationId, {
    settings,
    now,
    ...target,
    excludeBookingId: actual.id,
  });
  const spread = spreadByDay(
    all.filter((s) => Date.parse(s.startUtc) !== actual.scheduledAt.getTime()),
    { timezone: settings.timezone, limit: OFFERED, perDay: 3, now }
  );
  if (spread.length === 0) return { ok: false, text: TEXTO_SIN_HUECOS };
  return registrarYRedactar({
    organizationId: input.organizationId,
    conversationId: input.conversationId,
    intro: input.intro?.trim() || "Estos son los horarios a los que puedo mover tu cita:",
    spread,
    target,
  });
}

export async function bookSlot(input: {
  organizationId: string;
  conversationId: string;
  startUtc: string;
  confirmation?: string;
  /** Enrutamiento por anuncio: el servicio u oferta del flujo, para que la cita quede atribuida. */
  serviceId?: string;
  comboId?: string;
  durationMinutes?: number;
  /** Persona específica; sin ella se asigna a quien esté libre. */
  staffId?: string;
  /**
   * D7 — El servicio u oferta que el modelo NOMBRÓ al reservar (`book_slot.itemId`). Si la oferta se calculó para
   * otro, no se reserva el objetivo viejo: se re-ofrece con el nuevo.
   */
  pedido?: { serviceId?: string; comboId?: string; durationMinutes?: number };
}): Promise<AgendaTurn> {
  try {
    if (input.pedido && (input.pedido.serviceId || input.pedido.comboId)) {
      const ofertas = await getOffers(input.organizationId, input.conversationId);
      const ofrecida = findOffered(ofertas, input.startUtc);
      if (ofrecida && ofertaDeOtroObjetivo(offerTargetOf(ofrecida), input.pedido)) {
        const nuevos = await offerSlots({
          organizationId: input.organizationId,
          conversationId: input.conversationId,
          intro: "Los horarios cambian según lo que quieres agendar; estos son los que tengo para eso:",
          ...input.pedido,
          staffId: input.staffId,
        });
        return { ...nuevos, ok: false };
      }
    }

    const result = await createSessionBooking({
      organizationId: input.organizationId,
      conversationId: input.conversationId,
      startUtc: input.startUtc,
      source: "ai",
      requireOffer: true,
      serviceId: input.serviceId ?? null,
      comboId: input.comboId ?? null,
      // Sin duración definida en el servicio, `createSessionBooking` usa la franja estándar.
      durationMinutes: input.durationMinutes,
      staffId: input.staffId ?? null,
    });

    const porDefecto = `¡Listo! Te agendé para ${result.label}.`;
    // El enlace lo agrega SOLO el sistema y solo si es una dirección web válida de una reunión virtual. Una línea
    // «Enlace:» que haya escrito el modelo se quita siempre (si no hay reunión, no se promete; si la hay, no se duplica).
    const base = quitarLineasDeEnlace(input.confirmation?.trim() || porDefecto) || porDefecto;
    const enlace = parseMeetingLink(result.meetingLink);
    if (enlace) {
      return { ok: true, text: `${base}\nEnlace: ${enlace}` };
    }
    if (result.linkPending) {
      // La cita existe; el enlace no. No se promete lo que no se tiene.
      return {
        ok: true,
        text: `${base}\nEn un momento te comparto el enlace por aquí.`,
      };
    }
    return { ok: true, text: base };
  } catch (err) {
    if (!(err instanceof BookingError)) throw err;

    // D6 — Ya tiene una cita vigente: no se agenda otra encima. Se le dice cuál es y que se puede mover.
    if (err.code === "already_booked") {
      const cual = err.existing?.label ? ` para ${err.existing.label}` : "";
      return {
        ok: false,
        text: `Ya tienes una cita agendada${cual}. Si quieres cambiarla a otro horario, dímelo y te ofrezco opciones.`,
      };
    }

    // Se ocupó o el modelo inventó la hora: en ambos casos se re-ofrece con
    // datos reales en vez de discutir con el cliente.
    if (err.slots.length > 0) {
      const disculpa =
        err.code === "slot_taken"
          ? "Se me acaba de ocupar ese horario, ¡perdón!"
          : "Déjame confirmarte los horarios que tengo:";
      // Etiquetas cortas ya formadas por el motor (día y hora en 12 h).
      const lista = err.slots
        .slice(0, SHOWN)
        .map((s) => `• ${s.label}`)
        .join("\n");
      return { ok: false, text: `${disculpa}\n${lista}` };
    }
    return {
      ok: false,
      text: "No pude agendarlo en este momento. Lo reviso con el equipo y te confirmo.",
    };
  }
}

/**
 * Mueve la cita vigente al horario que el cliente eligió entre los ofrecidos para moverla (`reschedule_booking`).
 * Ocupado u ofrecido para otra cosa → se re-ofrece con datos reales; más de una cita o tope de movimientos → traspaso.
 */
export async function rescheduleSlot(input: {
  organizationId: string;
  conversationId: string;
  startUtc: string;
  confirmation?: string;
}): Promise<AgendaTurn> {
  try {
    const result = await rescheduleForAgent({
      organizationId: input.organizationId,
      conversationId: input.conversationId,
      startUtc: input.startUtc,
    });
    const porDefecto = `¡Listo! Moví tu cita para ${result.label}.`;
    const base = quitarLineasDeEnlace(input.confirmation?.trim() || porDefecto) || porDefecto;
    // Es la MISMA reunión en otra hora: el enlace no cambia. Se repite solo si ya existe y es válido.
    const enlace = parseMeetingLink(result.meetingLink);
    return { ok: true, text: enlace ? `${base}\nEnlace: ${enlace}` : base };
  } catch (err) {
    if (!(err instanceof BookingError)) throw err;
    switch (err.code) {
      case "ambiguous_booking":
        return { ok: false, handoff: true, text: TEXTO_AMBIGUA };
      case "reschedule_limit":
        return { ok: false, handoff: true, text: TEXTO_LIMITE };
      case "not_found":
        return { ok: false, text: TEXTO_SIN_CITA };
      case "slot_taken":
      case "slot_not_offered": {
        const nuevos = await offerRescheduleSlots({
          organizationId: input.organizationId,
          conversationId: input.conversationId,
          intro:
            err.code === "slot_taken"
              ? "Se me acaba de ocupar ese horario, ¡perdón! Estos son los que tengo para mover tu cita:"
              : "Déjame confirmarte los horarios disponibles para mover tu cita:",
        });
        return { ...nuevos, ok: false };
      }
      default:
        return {
          ok: false,
          text: "No pude mover tu cita en este momento. Lo reviso con el equipo y te confirmo.",
        };
    }
  }
}
