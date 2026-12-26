import { eventHoursIssue, normalizeEventHours, type EventHours } from "@/lib/event-hours";
import { z } from "zod";
import { answersBodySchema, questionsSchema, type EventQuestion } from "@/lib/event-form";
import { parseMeetingLink } from "@/lib/meeting-link";
import { normalizeMx } from "@/lib/phone-normalize";
import { addDaysISO, dayIsoInTz } from "@/lib/time/slots";

/**
 * Enlaces de reserva (Paso 1) — el «Tipo de evento»: lo que un visitante reserva desde un enlace público. PURO: lo
 * comparten el panel, la API del negocio, la API pública y las pruebas.
 *
 * Nada de lo que escribe quien configura se «acerca» solo: fuera de rango o de forma → 422 (`invalid_body`).
 */

export const EVENT_STATUSES = ["active", "paused"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const EVENT_MODALITIES = ["in_person", "video_call", "call_whatsapp"] as const;
export type EventModality = (typeof EVENT_MODALITIES)[number];

/**
 * Evento INTERNO de un servicio: para reservar un servicio sin que el negocio cree un evento a mano, el primer
 * visitante que abre su reserva hace que se cree uno oculto con este prefijo (sin migración). Nunca sale en las listas
 * del negocio ni en la Página de negocio; solo se llega a él por su enlace.
 */
export const IMPLICIT_EVENT_PREFIX = "servicio-";
export const implicitEventSlug = (serviceId: string): string => `${IMPLICIT_EVENT_PREFIX}${serviceId.toLowerCase()}`;
export const isImplicitEventSlug = (slug: string): boolean => slug.startsWith(IMPLICIT_EVENT_PREFIX);
export const serviceIdOfImplicitSlug = (slug: string): string | null => {
  const s = slug.toLowerCase();
  return s.startsWith(IMPLICIT_EVENT_PREFIX) && s.length > IMPLICIT_EVENT_PREFIX.length ? s.slice(IMPLICIT_EVENT_PREFIX.length) : null;
};

/**
 * Reglas del evento interno de un servicio (el de la Página de negocio): NO tiene reglas propias, hereda las de
 * Ajustes → Negocio → Agenda. El aviso mínimo y la ventana de días salen de ahí; sin respiro propio (rige el del
 * negocio), sin horario propio y sin tope diario.
 */
export function implicitEventRules(settings: { minNoticeHours: number; maxDaysAhead: number }) {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
  return {
    minNoticeMinutes: clamp(settings.minNoticeHours * 60, 0, 43200),
    maxAdvanceDays: clamp(settings.maxDaysAhead, 1, 365),
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    dailyBookingLimit: null as number | null,
    customHours: null,
  };
}

export const EVENT_ASSIGNMENTS = ["auto", "specific"] as const;
export type EventAssignment = (typeof EVENT_ASSIGNMENTS)[number];

export const EVENT_PRICING_MODES = ["free", "deposit", "full_payment"] as const;
export type EventPricingMode = (typeof EVENT_PRICING_MODES)[number];

export const MODALITY_LABEL: Record<EventModality, string> = {
  in_person: "Presencial",
  video_call: "Videollamada",
  call_whatsapp: "Llamada o WhatsApp",
};

export const PRICING_LABEL: Record<EventPricingMode, string> = {
  free: "Gratis",
  deposit: "Anticipo",
  full_payment: "Pago completo",
};

/** Rangos de cada regla (los mismos de los `check` de la tabla). */
export const EVENT_LIMITS = {
  durationMinutes: { min: 5, max: 480 },
  bufferMinutes: { min: 0, max: 240 },
  minNoticeMinutes: { min: 0, max: 43_200 },
  maxAdvanceDays: { min: 1, max: 365 },
  dailyBookingLimit: { min: 1, max: 200 },
  selfServiceCutoffMinutes: { min: 0, max: 43_200 },
  paymentHoldMinutes: { min: 5, max: 120 },
  paymentInstructions: 600,
  name: { min: 2, max: 80 },
  slug: { min: 2, max: 60 },
  description: 280,
  location: 200,
  callPhone: 40,
} as const;

/** Atajos de duración y aviso que ofrece el panel (el servidor acepta cualquier valor dentro del rango). */
export const DURATION_PRESETS = [15, 30, 45, 60, 90] as const;
export const NOTICE_PRESETS: readonly { minutes: number; label: string }[] = [
  { minutes: 0, label: "Sin aviso" },
  { minutes: 60, label: "1 hora" },
  { minutes: 120, label: "2 horas" },
  { minutes: 720, label: "12 horas" },
  { minutes: 1440, label: "1 día" },
  { minutes: 2880, label: "2 días" },
];

/** Palabras que no pueden ser el slug de un evento (rutas hermanas). */
const RESERVED_SLUGS = new Set(["api", "admin", "nuevo", "new", "reservar", "gracias", "cita"]);

/** «Consulta inicial» → «consulta-inicial» (sin acentos, minúsculas, guiones). */
export function slugify(text: string): string {
  const base = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, EVENT_LIMITS.slug.max)
    .replace(/-+$/g, "");
  return base;
}

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidSlug(slug: string): boolean {
  return (
    slug.length >= EVENT_LIMITS.slug.min &&
    slug.length <= EVENT_LIMITS.slug.max &&
    SLUG_RE.test(slug) &&
    !RESERVED_SLUGS.has(slug)
  );
}

const trimmed = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) =>
  z
    .union([trimmed(max), z.null()])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === null || v === "" ? null : v));

const intIn = (r: { min: number; max: number }, label: string) =>
  z
    .number({ invalid_type_error: `${label}: debe ser un número` })
    .int(`${label}: debe ser un entero`)
    .min(r.min, `${label}: mínimo ${r.min}`)
    .max(r.max, `${label}: máximo ${r.max}`);

const fields = {
  name: z
    .string()
    .trim()
    .min(EVENT_LIMITS.name.min, "El nombre es muy corto")
    .max(EVENT_LIMITS.name.max, "El nombre es muy largo"),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .refine(isValidSlug, "El enlace solo admite letras, números y guiones (2 a 60 caracteres)"),
  description: optionalText(EVENT_LIMITS.description),
  color: z
    .union([z.string().regex(/^#[0-9a-fA-F]{6}$/, "Color inválido"), z.null()])
    .optional()
    .transform((v) => (v === undefined ? undefined : v ? v.toLowerCase() : null)),
  status: z.enum(EVENT_STATUSES),
  modality: z.enum(EVENT_MODALITIES),
  locationText: optionalText(EVENT_LIMITS.location),
  meetingUrl: z
    .union([z.string(), z.null()])
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      const raw = (v ?? "").trim();
      if (!raw) return null;
      const ok = parseMeetingLink(raw);
      if (!ok) {
        ctx.addIssue({ code: "custom", message: "El enlace de la videollamada no es una dirección web válida" });
        return z.NEVER;
      }
      return ok;
    }),
  callPhone: optionalText(EVENT_LIMITS.callPhone),
  durationMinutes: intIn(EVENT_LIMITS.durationMinutes, "Duración"),
  bufferBeforeMinutes: intIn(EVENT_LIMITS.bufferMinutes, "Respiro antes"),
  bufferAfterMinutes: intIn(EVENT_LIMITS.bufferMinutes, "Respiro después"),
  minNoticeMinutes: intIn(EVENT_LIMITS.minNoticeMinutes, "Anticipación mínima"),
  maxAdvanceDays: intIn(EVENT_LIMITS.maxAdvanceDays, "Ventana máxima"),
  dailyBookingLimit: z
    .union([intIn(EVENT_LIMITS.dailyBookingLimit, "Tope diario"), z.null()])
    .optional(),
  assignmentMode: z.enum(EVENT_ASSIGNMENTS),
  staffId: z.union([z.string().min(1), z.null()]).optional(),
  serviceId: z.union([z.string().min(1), z.null()]).optional(),
  pricingMode: z.enum(EVENT_PRICING_MODES),
  priceCents: z.number({ invalid_type_error: "Monto: debe ser un número" }).int().min(0).max(100_000_000),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "Moneda: 3 letras (PEN, USD…)"),
  /** Paso 3 — autogestión del cliente. */
  allowClientCancel: z.boolean(),
  allowClientReschedule: z.boolean(),
  selfServiceCutoffMinutes: intIn(EVENT_LIMITS.selfServiceCutoffMinutes, "Plazo para cambios"),
  /** Paso 4 — cómo pagar y cuánto se retiene el hueco mientras tanto. */
  paymentInstructions: optionalText(EVENT_LIMITS.paymentInstructions),
  /** Paso C: días y franjas propios (null = el horario del negocio). Se valida con `eventHoursIssue` y se normaliza. */
  customHours: z
    .union([z.record(z.string(), z.array(z.object({ start: z.string(), end: z.string() }))), z.null()])
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      if (v === null) return null;
      const issue = eventHoursIssue(v);
      if (issue) {
        ctx.addIssue({ code: "custom", message: issue });
        return z.NEVER;
      }
      return normalizeEventHours(v);
    }),
  /** Paso B: id de una imagen de la biblioteca de Medios (la pertenencia a la organización la comprueba el servidor). */
  coverMediaId: z
    .union([z.string().trim().min(1).max(64), z.null()])
    .optional(),
  paymentHoldMinutes: intIn(EVENT_LIMITS.paymentHoldMinutes, "Tiempo para pagar"),
};

/** Reglas que cruzan campos. Se aplican al evento COMPLETO (al crear, o ya fusionado al editar). */
export type EventRuleInput = {
  assignmentMode: EventAssignment;
  staffId?: string | null;
  pricingMode: EventPricingMode;
  priceCents: number;
};

/** Los problemas entre campos de un evento completo (vacío = coherente). Los usan el esquema y la edición. */
export function eventRuleIssues(v: EventRuleInput): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  if (v.assignmentMode === "specific" && !v.staffId) {
    out.push({ path: "staffId", message: "Elige a la persona que atiende" });
  }
  if (v.pricingMode === "free" && v.priceCents !== 0) {
    out.push({ path: "priceCents", message: "Un evento gratis no lleva monto" });
  }
  if (v.pricingMode !== "free" && v.priceCents <= 0) {
    out.push({ path: "priceCents", message: "Indica el monto a cobrar" });
  }
  return out;
}

export function eventRules(v: EventRuleInput, ctx: z.RefinementCtx): void {
  for (const i of eventRuleIssues(v)) ctx.addIssue({ code: "custom", path: [i.path], message: i.message });
}

/** Crear: lo omitido toma el valor por defecto. Estricto: una clave desconocida es un 422. */
export const eventTypeCreateSchema = z
  .object({
    name: fields.name,
    slug: fields.slug.optional(),
    description: fields.description,
    color: fields.color,
    status: fields.status.default("active"),
    modality: fields.modality.default("in_person"),
    locationText: fields.locationText,
    meetingUrl: fields.meetingUrl,
    callPhone: fields.callPhone,
    durationMinutes: fields.durationMinutes.default(30),
    bufferBeforeMinutes: fields.bufferBeforeMinutes.default(0),
    bufferAfterMinutes: fields.bufferAfterMinutes.default(0),
    minNoticeMinutes: fields.minNoticeMinutes.default(120),
    maxAdvanceDays: fields.maxAdvanceDays.default(30),
    dailyBookingLimit: fields.dailyBookingLimit,
    assignmentMode: fields.assignmentMode.default("auto"),
    staffId: fields.staffId,
    serviceId: fields.serviceId,
    pricingMode: fields.pricingMode.default("free"),
    priceCents: fields.priceCents.default(0),
    currency: fields.currency.optional(),
    questions: questionsSchema.default([]),
    allowClientCancel: fields.allowClientCancel.default(true),
    allowClientReschedule: fields.allowClientReschedule.default(true),
    selfServiceCutoffMinutes: fields.selfServiceCutoffMinutes.default(1440),
    paymentInstructions: fields.paymentInstructions,
    paymentHoldMinutes: fields.paymentHoldMinutes.default(15),
    coverMediaId: fields.coverMediaId,
    customHours: fields.customHours,
  })
  .strict()
  .superRefine(eventRules);

export type EventTypeCreate = z.output<typeof eventTypeCreateSchema>;

/** Editar: solo lo que viene; las reglas cruzadas se vuelven a comprobar con el resultado ya fusionado. */
export const eventTypePatchSchema = z
  .object({
    name: fields.name,
    slug: fields.slug,
    description: fields.description,
    color: fields.color,
    status: fields.status,
    modality: fields.modality,
    locationText: fields.locationText,
    meetingUrl: fields.meetingUrl,
    callPhone: fields.callPhone,
    durationMinutes: fields.durationMinutes,
    bufferBeforeMinutes: fields.bufferBeforeMinutes,
    bufferAfterMinutes: fields.bufferAfterMinutes,
    minNoticeMinutes: fields.minNoticeMinutes,
    maxAdvanceDays: fields.maxAdvanceDays,
    dailyBookingLimit: fields.dailyBookingLimit,
    assignmentMode: fields.assignmentMode,
    staffId: fields.staffId,
    serviceId: fields.serviceId,
    pricingMode: fields.pricingMode,
    priceCents: fields.priceCents,
    currency: fields.currency,
    questions: questionsSchema,
    allowClientCancel: fields.allowClientCancel,
    allowClientReschedule: fields.allowClientReschedule,
    selfServiceCutoffMinutes: fields.selfServiceCutoffMinutes,
    paymentInstructions: fields.paymentInstructions,
    paymentHoldMinutes: fields.paymentHoldMinutes,
    coverMediaId: fields.coverMediaId,
    customHours: fields.customHours,
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "No hay nada que cambiar");

export type EventTypePatch = z.output<typeof eventTypePatchSchema>;

/* ============================================================ El visitante (enlace público) */

/** Nombre: solo letras (con tildes y ñ) y espacios. */
export const NAME_INVALID_CHARS = /[^\p{L}\s]/gu;

export const VISITOR_LIMITS = { name: { min: 2, max: 80 }, notes: 500, email: 254 } as const;

/** Solo dígitos con código de país (el mismo formato que usa WhatsApp), 8 a 15. `null` = no es un teléfono. */
export function normalizeVisitorPhone(raw: string): string | null {
  const digits = raw.replace(/[\s().\-+]/g, "");
  if (!/^\d{8,15}$/.test(digits)) return null;
  return normalizeMx(digits);
}

export const visitorSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(VISITOR_LIMITS.name.min, "Escribe tu nombre")
      .max(VISITOR_LIMITS.name.max, "El nombre es muy largo")
      .regex(/^[\p{L}\s]+$/u, "El nombre solo puede tener letras")
      .regex(/^\p{L}+\s+\p{L}+/u, "Escribe tu nombre y apellido"),
    phone: z
      .string()
      .trim()
      .transform((v, ctx) => {
        const n = normalizeVisitorPhone(v);
        if (!n) {
          ctx.addIssue({ code: "custom", message: "Escribe tu celular de WhatsApp (9 dígitos)" });
          return z.NEVER;
        }
        return n;
      }),
    email: z
      .union([z.string().trim().email("Correo inválido").max(VISITOR_LIMITS.email), z.literal("")])
      .optional()
      .transform((v) => (v ? v.toLowerCase() : null)),
    notes: z
      .string()
      .trim()
      .max(VISITOR_LIMITS.notes, "Las notas son muy largas")
      .optional()
      .transform((v) => (v ? v : null)),
    /** Señuelo anti-bots: una persona nunca lo llena. */
    website: z.string().max(200).optional(),
  })
  .strict();

export type VisitorInput = z.output<typeof visitorSchema>;

export const publicBookSchema = z
  .object({
    startUtc: z.string().datetime({ offset: true }),
    visitor: visitorSchema,
    /** Paso 2: las respuestas del formulario del evento (por `key`); las revalida el servidor con la definición vigente. */
    answers: answersBodySchema,
    /** Profesional elegido por el visitante (solo en eventos de asignación automática); ausente = «Cualquiera». */
    staffId: z.string().trim().min(1).max(64).nullish(),
    /** «Extras disponibles» elegidos: `{ idDelServicio: cantidad }`. El servidor los valida contra el catálogo. */
    extras: z.record(z.string().min(1).max(64), z.number().int().min(1).max(5)).optional(),
  })
  .strict();

/* ============================================================ Reglas de tiempo */

/** Último día (AAAA-MM-DD, en la zona del negocio) en que se puede reservar: hoy + `maxAdvanceDays`. */
export function lastBookableDay(now: Date, tz: string, maxAdvanceDays: number): string {
  return addDaysISO(dayIsoInTz(now, tz), Math.max(0, maxAdvanceDays));
}

/** ¿El instante cae dentro de la ventana máxima a futuro del evento? (por DÍA del negocio, no por horas) */
export function withinAdvanceWindow(startUtc: Date, now: Date, tz: string, maxAdvanceDays: number): boolean {
  return dayIsoInTz(startUtc, tz) <= lastBookableDay(now, tz, maxAdvanceDays);
}

/**
 * El respiro efectivo de un evento: el del NEGOCIO (`bufferMinutes`, siempre se respeta) o el del evento, el que
 * sea mayor, por cada lado. El motor deja `before` de aire respecto a la cita que va antes y `after` respecto a la
 * que va después.
 */
export function effectiveBuffers(
  businessBufferMinutes: number,
  event: { bufferBeforeMinutes: number; bufferAfterMinutes: number }
): { before: number; after: number } {
  const base = Math.max(0, businessBufferMinutes);
  return { before: Math.max(base, event.bufferBeforeMinutes), after: Math.max(base, event.bufferAfterMinutes) };
}

/** La ruta pública del evento. */
export function publicEventPath(orgSlug: string, eventSlug: string): string {
  return `/reservar/${encodeURIComponent(orgSlug)}/${encodeURIComponent(eventSlug)}`;
}

/** Cuántos días enteros del rango pedido se aceptan al consultar la disponibilidad pública. */
export const PUBLIC_RANGE_MAX_DAYS = 62;

/** Un tipo de evento tal como lo ve el panel del negocio (lo que devuelve `/api/event-types`). */
export type EventTypeView = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  color: string | null;
  status: EventStatus;
  modality: EventModality;
  locationText: string | null;
  meetingUrl: string | null;
  callPhone: string | null;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
  dailyBookingLimit: number | null;
  assignmentMode: EventAssignment;
  staffId: string | null;
  serviceId: string | null;
  pricingMode: EventPricingMode;
  priceCents: number;
  currency: string;
  /** Paso 2: el formulario dinámico (en orden). */
  questions: EventQuestion[];
  /** Paso 3: lo que el cliente puede hacer solo con su cita y hasta cuándo (minutos antes de la cita). */
  allowClientCancel: boolean;
  allowClientReschedule: boolean;
  selfServiceCutoffMinutes: number;
  /** Paso 4: cómo se le pide el pago al cliente y cuántos minutos se le retiene el hueco. */
  paymentInstructions: string | null;
  paymentHoldMinutes: number;
  /** Paso B: portada opcional (id en Medios y la URL con la que se pinta). */
  coverMediaId: string | null;
  coverUrl: string | null;
  /** Paso C: horario propio (null = el del negocio) y, si no deja ningún día reservable, el aviso para el panel. */
  customHours: EventHours | null;
  hoursNote: string | null;
  /** Paso C: estado del servicio vinculado (null = sin servicio). Uno desactivado o archivado frena las reservas nuevas. */
  serviceStatus: "ok" | "inactive" | "archived" | null;
  createdAt: string;
  updatedAt: string;
  staffName: string | null;
  serviceName: string | null;
  upcomingBookings: number;
  problem: string | null;
};

/** «2 horas», «1 día», «45 min»… para mostrar un aviso mínimo en minutos. */
export function minutesLabel(minutes: number): string {
  if (minutes <= 0) return "Sin aviso";
  if (minutes % 1440 === 0) return minutes === 1440 ? "1 día" : `${minutes / 1440} días`;
  if (minutes % 60 === 0) return minutes === 60 ? "1 hora" : `${minutes / 60} horas`;
  return `${minutes} min`;
}
