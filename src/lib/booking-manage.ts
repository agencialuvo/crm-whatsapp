import { z } from "zod";
import type { PublicPayment } from "@/lib/booking-payment";

/**
 * Enlaces de reserva (Paso 3) — la autogestión de una cita por enlace: reglas PURAS (sin base ni red) que comparten el
 * servidor, la página del cliente y las pruebas.
 *
 *  - `selfServiceDecision`: ¿puede el cliente cancelar o reprogramar ahora? (reglas del tipo de evento + anticipación).
 *  - `BookingLinkRunContext`: lo que una cita por enlace le presta a las automatizaciones (`{{evento}}`,
 *    `{{enlace_gestion}}`…), para que la confirmación y los recordatorios lleven los datos clave.
 */

/** Cuántas veces puede mover SOLA una misma cita el cliente (después, que hable con el negocio). */
export const MAX_CLIENT_RESCHEDULES = 3;

export type SelfServiceRules = {
  allowCancel: boolean;
  allowReschedule: boolean;
  /** Hasta cuántos minutos ANTES de la cita puede hacerlo solo; 0 = hasta que empiece. */
  cutoffMinutes: number;
};

export type SelfServiceBlock =
  /** El negocio no habilitó esa acción para este evento. */
  | "disabled"
  /** Ya pasó el límite de anticipación. */
  | "too_late"
  /** La cita ya empezó o terminó. */
  | "past"
  /** La cita ya no está vigente (cancelada, realizada, no asistió). */
  | "closed"
  /** Ya la movió el máximo de veces por su cuenta. */
  | "limit"
  /** Paso 4: la reserva espera su pago; mientras no se confirme no se puede mover. */
  | "unpaid";

export type SelfServiceAction = { ok: true } | { ok: false; reason: SelfServiceBlock; message: string };

export type SelfServiceDecision = {
  cancel: SelfServiceAction;
  reschedule: SelfServiceAction;
  /** Último instante en que puede gestionarla solo (cita − anticipación). */
  deadline: Date;
};

const CONTACT = "Comunícate con el negocio para hacer este cambio.";

const BLOCK_MESSAGE: Record<SelfServiceBlock, (verb: string) => string> = {
  disabled: (verb) => `Este evento no permite ${verb} por tu cuenta. ${CONTACT}`,
  too_late: (verb) => `Ya pasó el plazo para ${verb} por tu cuenta. ${CONTACT}`,
  past: () => "Esta cita ya empezó o ya pasó.",
  closed: () => "Esta cita ya no está vigente.",
  limit: (verb) => `Ya usaste los cambios que se pueden hacer por tu cuenta, así que no puedes ${verb} de nuevo. ${CONTACT}`,
  unpaid: () => "Tu reserva está esperando el pago. Cuando se confirme podrás reprogramarla.",
};

const block = (reason: SelfServiceBlock, verb: string): SelfServiceAction => ({
  ok: false,
  reason,
  message: BLOCK_MESSAGE[reason](verb),
});

/** Último instante para gestionar la cita sin ayuda del negocio. */
export function selfServiceDeadline(scheduledAt: Date, cutoffMinutes: number): Date {
  return new Date(scheduledAt.getTime() - Math.max(0, cutoffMinutes) * 60_000);
}

/**
 * Qué puede hacer el cliente con su cita. Orden de los motivos: cita no vigente → ya empezó → acción no habilitada →
 * fuera de plazo (→ límite de cambios, solo al reprogramar). Con `cutoffMinutes = 0` se puede hasta que la cita empiece.
 */
export function selfServiceDecision(input: {
  status: string;
  scheduledAt: Date;
  now: Date;
  rules: SelfServiceRules;
  /** Cuántas veces la movió ya el propio cliente. */
  clientReschedules?: number;
}): SelfServiceDecision {
  const { status, scheduledAt, now, rules } = input;
  const deadline = selfServiceDeadline(scheduledAt, rules.cutoffMinutes);
  const decide = (enabled: boolean, verb: string, extra?: SelfServiceAction): SelfServiceAction => {
    if (status === "pendiente_pago") return { ok: false, reason: "unpaid", message: BLOCK_MESSAGE.unpaid(verb) };
    if (status !== "agendada") return block("closed", verb);
    if (scheduledAt.getTime() <= now.getTime()) return block("past", verb);
    if (!enabled) return block("disabled", verb);
    if (now.getTime() > deadline.getTime()) return block("too_late", verb);
    return extra ?? { ok: true };
  };
  const limitHit = (input.clientReschedules ?? 0) >= MAX_CLIENT_RESCHEDULES;
  // Paso 4: quien aún no pagó puede soltar su reserva cuando quiera (mientras la cita no haya empezado): no es una
  // cancelación de una cita confirmada, así que no la frena el plazo ni el permiso del evento.
  const abandon: SelfServiceAction | null =
    status === "pendiente_pago" && scheduledAt.getTime() > now.getTime() ? { ok: true } : null;
  return {
    cancel: abandon ?? decide(rules.allowCancel, "cancelar"),
    reschedule: decide(rules.allowReschedule, "reprogramar", limitHit ? block("limit", "reprogramar") : undefined),
    deadline,
  };
}

/* ============================================================ Autogestión: formas de la API */

/** Lo que ve el cliente en la página de su cita. Nada de otras personas ni de otros negocios. */
export type ManagedBookingView = {
  organizationName: string;
  eventName: string;
  eventSlug: string | null;
  orgSlug: string | null;
  status: "agendada" | "cancelada" | "realizada" | "no_show" | "pendiente_pago";
  startUtc: string;
  /** «jueves 25 de diciembre, 3:00 p.m.» en la zona del negocio. */
  label: string;
  time: string;
  durationMinutes: number;
  modality: string;
  modalityLabel: string;
  locationText: string | null;
  callPhone: string | null;
  meetingLink: string | null;
  staffName: string | null;
  timezone: string;
  /** Respuestas del formulario ya en texto, para repasarlas. */
  answers: { label: string; display: string }[];
  /** Límite para gestionarla sola (ISO) y lo que puede hacer ahora. */
  deadline: string;
  deadlineLabel: string;
  canCancel: boolean;
  canReschedule: boolean;
  /** Por qué no, en lenguaje claro (null si puede). */
  cancelMessage: string | null;
  rescheduleMessage: string | null;
  /** Paso 4: el cobro de la reserva (null si el evento no cobra). Con `pending`, la reserva solo retiene el hueco. */
  payment: PublicPayment | null;
};

export const rescheduleBodySchema = z.object({ startUtc: z.string().datetime({ offset: true }) }).strict();

/* ============================================================ Datos de la cita para las automatizaciones */

/** Lo que viaja en `automation_run.context.bookingLink` de una cita por enlace (texto ya listo para un mensaje). */
export type BookingLinkRunContext = {
  eventName: string;
  modalityLabel: string;
  /** Sede / teléfono / texto del lugar; «» si no aplica. */
  place: string;
  meetingLink: string;
  staffName: string;
  manageUrl: string;
  /** Una línea por respuesta («Motivo: …»). */
  answers: string;
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Lee `context.bookingLink` con tolerancia (un contexto viejo o mal formado no rompe el envío). */
export function readBookingLinkContext(ctx: Record<string, unknown> | null | undefined): BookingLinkRunContext | null {
  const raw = ctx?.bookingLink;
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  return {
    eventName: str(o.eventName),
    modalityLabel: str(o.modalityLabel),
    place: str(o.place),
    meetingLink: str(o.meetingLink),
    staffName: str(o.staffName),
    manageUrl: str(o.manageUrl),
    answers: str(o.answers),
  };
}

/** Las variables de una cita por enlace que acepta `renderVars`: la clave (en minúsculas) → su valor. */
export function bookingLinkVar(ctx: BookingLinkRunContext | null | undefined, key: string): string | null {
  if (!ctx) return null;
  switch (key) {
    case "evento":
      return ctx.eventName;
    case "modalidad":
      return ctx.modalityLabel;
    case "lugar":
      return ctx.place;
    case "enlace_reunion":
      return ctx.meetingLink;
    case "profesional":
      return ctx.staffName;
    case "enlace_gestion":
      return ctx.manageUrl;
    case "respuestas":
      return ctx.answers;
    default:
      return null;
  }
}

export const BOOKING_LINK_VAR_KEYS = ["evento", "modalidad", "lugar", "enlace_reunion", "profesional", "enlace_gestion", "respuestas"] as const;
