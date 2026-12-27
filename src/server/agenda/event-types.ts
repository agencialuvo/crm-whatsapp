import { and, asc, eq, gt, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { profileDefaults } from "@/lib/business-profile";
import { getBusinessProfile, parseOrgMetadata } from "@/server/business-profile";
import { publicBusinessName } from "@/lib/branding";
import { scoped } from "@/lib/db/tenant";
import {
  EVENT_LIMITS,
  eventRuleIssues,
  isValidSlug,
  lastBookableDay,
  MODALITY_LABEL,
  minutesLabel,
  PUBLIC_RANGE_MAX_DAYS,
  slugify,
  type VisitorInput,
  type EventTypeCreate,
  type EventTypePatch,
  type EventTypeView,
  type EventModality,
} from "@/lib/event-types";
import { hasOpenDay, intersectHours } from "@/lib/event-hours";
import { priceLabel } from "@/lib/salon/format";
import { BOOKING_MAX_MINUTES, extrasNote, resolvePicks, type PublicExtra } from "@/lib/service-extras";
import { publicExtrasOf } from "@/server/business/service-extras";
import { IMPLICIT_EVENT_PREFIX, implicitEventRules, serviceIdOfImplicitSlug } from "@/lib/event-types";
import { resolveForm, type EventQuestion } from "@/lib/event-form";
import { addDaysISO, dayIsoInTz, format12h, todayInTz, zonedWallClockToUtc } from "@/lib/time/slots";
import { computeAvailability, computeBookableSlots } from "@/server/agenda/availability";
import { anyoneAvailable, staffStatusFor, type StaffStatus } from "@/lib/booking-staff";
import { getSettings } from "@/server/agenda/settings";
import { BookingError, createSessionBooking, type EventBookingRules } from "@/server/agenda/service";
import { signManageToken } from "@/server/agenda/booking-link";
import { chargeFor, holdExpiry, PAYMENT_MODE_LABEL, moneyLabel, type PublicPayment } from "@/lib/booking-payment";
import { getBranding } from "@/server/branding";
import { getOrCreateContactByIdentity } from "@/server/inbox/identity";
import { createLeadForContact } from "@/server/inbox/lead-activity";
import { getPlanAccess } from "@/server/business/saas-guard";
import { subscriptionInactive } from "@/server/saas/enforcement";

/**
 * Enlaces de reserva (Paso 1) — el «Tipo de evento»: gestión, disponibilidad pública y reserva.
 *
 * NO es un motor aparte: calcula los huecos con `computeAvailability` y reserva con `createSessionBooking`, así que
 * hereda el horario del negocio, los turnos del equipo, los bloqueos (también los de Google Calendar), los cupos, el
 * respiro y el índice único que impide la doble reserva. Todo por `scoped()`.
 */

type EventRow = typeof schema.eventType.$inferSelect;
type ServiceStatus = "ok" | "inactive" | "archived" | null;

/** Estado de un servicio del catálogo para decidir si el evento que lo usa se puede reservar. */
const serviceStatusOf = (s: { active: boolean; deletedAt: Date | null } | undefined): ServiceStatus =>
  !s ? null : s.deletedAt ? "archived" : s.active ? "ok" : "inactive";

/** Lo que el panel del negocio ve de un tipo de evento. */
export type EventTypeDto = EventTypeView;

/** El formulario del visitante no cuadra con la definición vigente (falta algo obligatorio o un valor no vale). */
export class EventFormError extends Error {
  constructor(public errors: Record<string, string>) {
    super("El formulario tiene respuestas por corregir.");
    this.name = "EventFormError";
  }
}

export class EventTypeError extends Error {
  constructor(
    public code: "not_found" | "slug_taken" | "invalid",
    message: string,
    public field?: string
  ) {
    super(message);
    this.name = "EventTypeError";
  }
}

const isUniqueViolation = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
};

/** ¿Algo que el visitante nunca debería ver en un evento activo? Lo detecta el panel para avisar. */
export function eventProblem(
  e: Pick<EventRow, "assignmentMode" | "staffId" | "modality" | "locationText" | "pricingMode" | "paymentInstructions">,
  serviceStatus: ServiceStatus = null
): string | null {
  // Paso C: un servicio desactivado o archivado no se puede agendar; las citas que ya existen no se tocan.
  if (serviceStatus === "inactive") return "El servicio vinculado está desactivado: reactívalo en Servicios o quita el vínculo.";
  if (serviceStatus === "archived") return "El servicio vinculado ya no existe en el catálogo: elige otro o quita el vínculo.";
  if (e.assignmentMode === "specific" && !e.staffId) {
    return "La persona asignada ya no existe: elige a quién atiende o usa asignación automática.";
  }
  // Paso 4: un evento que cobra sin decir cómo pagar no se puede reservar (no se agenda gratis por error).
  if (e.pricingMode !== "free" && !e.paymentInstructions?.trim()) {
    return "Este evento cobra, pero falta escribir cómo debe pagar el cliente (Cobro → «Cómo pagar»).";
  }
  return null;
}

/* ============================================================ Gestión (panel del negocio) */

async function toDtos(organizationId: string, rows: EventRow[]): Promise<EventTypeDto[]> {
  if (rows.length === 0) return [];
  const db = getDb();
  const [staffRows, serviceRows, counts] = await Promise.all([
    db
      .select({ id: schema.staff.id, name: schema.staff.name })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId)),
    db
      .select({ id: schema.service.id, name: schema.service.name, active: schema.service.active, deletedAt: schema.service.deletedAt })
      .from(schema.service)
      .where(scoped(schema.service.organizationId, organizationId)),
    db
      .select({ eventTypeId: schema.booking.eventTypeId, n: sql<number>`count(*)::int` })
      .from(schema.booking)
      .where(
        scoped(
          schema.booking.organizationId,
          organizationId,
          eq(schema.booking.status, "agendada"),
          eq(schema.booking.isTest, false),
          gte(schema.booking.scheduledAt, new Date())
        )
      )
      .groupBy(schema.booking.eventTypeId),
  ]);
  const staffName = new Map(staffRows.map((s) => [s.id, s.name]));
  const serviceName = new Map(serviceRows.map((s) => [s.id, s.name]));
  const serviceState = new Map(serviceRows.map((s) => [s.id, serviceStatusOf(s)]));
  const businessHours = rows.some((r) => r.customHours) ? (await getSettings(organizationId)).weeklyHours : null;
  const upcoming = new Map(counts.map((c) => [c.eventTypeId, c.n]));
  return rows.map(({ organizationId: _org, createdAt, updatedAt, ...e }) => ({
    ...e,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    staffName: e.staffId ? (staffName.get(e.staffId) ?? null) : null,
    serviceName: e.serviceId ? (serviceName.get(e.serviceId) ?? null) : null,
    upcomingBookings: upcoming.get(e.id) ?? 0,
    coverUrl: coverUrlOf(e.coverMediaId),
    customHours: e.customHours ?? null,
    hoursNote:
      e.customHours && businessHours && !hasOpenDay(intersectHours(businessHours, e.customHours))
        ? "Estos días y horas no coinciden con el horario del negocio (Ajustes → Agenda): hoy no tendría ningún horario libre."
        : null,
    serviceStatus: e.serviceId ? (serviceState.get(e.serviceId) ?? null) : null,
    problem: eventProblem(e, e.serviceId ? (serviceState.get(e.serviceId) ?? null) : null),
  }));
}

/** Condición SQL: no es el evento interno de un servicio (esos no se listan ni se ofrecen). */
export const notImplicit = () => sql`${schema.eventType.slug} not like ${`${IMPLICIT_EVENT_PREFIX}%`}`;

/**
 * El evento interno de un servicio (se crea al primer uso y se mantiene al día con el servicio). `null` si el
 * servicio no existe, es «Otro», está inactivo o archivado: entonces no se puede reservar.
 */
async function ensureImplicitEvent(organizationId: string, serviceIdLower: string, existing: EventRow | undefined): Promise<EventRow | null> {
  const db = getDb();
  const [svc] = await db
    .select()
    .from(schema.service)
    .where(scoped(schema.service.organizationId, organizationId, sql`lower(${schema.service.id}) = ${serviceIdLower}`))
    .limit(1);
  if (!svc || !svc.active || svc.deletedAt || svc.isOther) return null;
  const settings = await getSettings(organizationId);
  const duration = Math.min(480, Math.max(5, svc.durationMinutes ?? settings.slotMinutes));
  // La reserva de la Página de negocio se rige por Ajustes → Agenda: el aviso mínimo y los días reservables se copian de ahí
  // en cada apertura (si el negocio los cambia, el evento se pone al día solo).
  const want = { name: svc.name, description: svc.description, durationMinutes: duration, serviceId: svc.id, coverMediaId: svc.imageMediaId, ...implicitEventRules(settings) };
  if (existing) {
    if (
      existing.name === want.name && existing.description === want.description && existing.durationMinutes === duration && existing.serviceId === svc.id && existing.coverMediaId === want.coverMediaId &&
      existing.minNoticeMinutes === want.minNoticeMinutes && existing.maxAdvanceDays === want.maxAdvanceDays && existing.bufferBeforeMinutes === 0 && existing.bufferAfterMinutes === 0 &&
      existing.dailyBookingLimit === null && existing.customHours == null
    ) return existing;
    const [updated] = await db.update(schema.eventType).set({ ...want, updatedAt: new Date() }).where(scoped(schema.eventType.organizationId, organizationId, eq(schema.eventType.id, existing.id))).returning();
    return updated ?? existing;
  }
  await db
    .insert(schema.eventType)
    .values({ id: newId("eventType"), organizationId, slug: `${IMPLICIT_EVENT_PREFIX}${serviceIdLower}`, status: "active", modality: "in_person", assignmentMode: "auto", pricingMode: "free", priceCents: 0, ...want })
    .onConflictDoNothing();
  const [row] = await db.select().from(schema.eventType).where(scoped(schema.eventType.organizationId, organizationId, eq(schema.eventType.slug, `${IMPLICIT_EVENT_PREFIX}${serviceIdLower}`))).limit(1);
  return row ?? null;
}

export async function listEventTypes(organizationId: string): Promise<EventTypeDto[]> {
  const rows = await getDb()
    .select()
    .from(schema.eventType)
    .where(scoped(schema.eventType.organizationId, organizationId, notImplicit()))
    .orderBy(asc(schema.eventType.createdAt));
  return toDtos(organizationId, rows);
}

async function loadEventRow(organizationId: string, id: string): Promise<EventRow | null> {
  const [row] = await getDb()
    .select()
    .from(schema.eventType)
    .where(scoped(schema.eventType.organizationId, organizationId, eq(schema.eventType.id, id)))
    .limit(1);
  return row ?? null;
}

export async function getEventType(organizationId: string, id: string): Promise<EventTypeDto | null> {
  const row = await loadEventRow(organizationId, id);
  return row ? (await toDtos(organizationId, [row]))[0]! : null;
}

/** La persona y el servicio elegidos tienen que ser de ESTE negocio (y estar vigentes). */
/** La URL con la que se pinta una portada de la biblioteca de Medios (la misma ruta que usa el catálogo). */
const coverUrlOf = (mediaId: string | null): string | null => (mediaId ? `/api/medios/${mediaId}/archivo` : null);

async function assertRefs(
  organizationId: string,
  refs: { staffId?: string | null; serviceId?: string | null; coverMediaId?: string | null }
): Promise<void> {
  const db = getDb();
  if (refs.coverMediaId) {
    // La portada tiene que ser una IMAGEN de la biblioteca de ESTA organización (nunca la de otra).
    const [media] = await db
      .select({ kind: schema.mediaLibraryItem.kind })
      .from(schema.mediaLibraryItem)
      .where(scoped(schema.mediaLibraryItem.organizationId, organizationId, eq(schema.mediaLibraryItem.id, refs.coverMediaId)))
      .limit(1);
    if (!media || media.kind !== "image") {
      throw new EventTypeError("invalid", "Esa imagen no existe en tu biblioteca de Medios.", "coverMediaId");
    }
  }
  if (refs.staffId) {
    const [row] = await db
      .select({ id: schema.staff.id })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.id, refs.staffId), eq(schema.staff.active, true)))
      .limit(1);
    if (!row) throw new EventTypeError("invalid", "Esa persona no existe o está desactivada.", "staffId");
  }
  if (refs.serviceId) {
    const [row] = await db
      .select({ id: schema.service.id, active: schema.service.active, deletedAt: schema.service.deletedAt, isOther: schema.service.isOther })
      .from(schema.service)
      .where(scoped(schema.service.organizationId, organizationId, eq(schema.service.id, refs.serviceId)))
      .limit(1);
    if (!row || row.isOther || row.deletedAt || !row.active) {
      throw new EventTypeError("invalid", "Ese servicio no existe o está desactivado.", "serviceId");
    }
  }
}

/** Un slug libre a partir del nombre: `consulta`, `consulta-2`, … */
async function freeSlug(organizationId: string, wanted: string): Promise<string> {
  const rows = await getDb()
    .select({ slug: schema.eventType.slug })
    .from(schema.eventType)
    .where(scoped(schema.eventType.organizationId, organizationId));
  const taken = new Set(rows.map((r) => r.slug));
  const base = isValidSlug(wanted) ? wanted : "evento";
  if (!taken.has(base)) return base;
  for (let n = 2; n < 200; n++) {
    const candidate = `${base.slice(0, 56)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 48)}-${newId("eventType").slice(-8)}`;
}

export async function createEventType(organizationId: string, input: EventTypeCreate): Promise<EventTypeDto> {
  await assertRefs(organizationId, input);
  const explicitSlug = input.slug?.trim();
  if (explicitSlug) {
    const [clash] = await getDb()
      .select({ id: schema.eventType.id })
      .from(schema.eventType)
      .where(scoped(schema.eventType.organizationId, organizationId, eq(schema.eventType.slug, explicitSlug)))
      .limit(1);
    if (clash) throw new EventTypeError("slug_taken", "Ya tienes un evento con ese enlace.", "slug");
  }
  const slug = explicitSlug || (await freeSlug(organizationId, slugify(input.name)));
  const currency = input.currency ?? (await getBranding(organizationId)).currency ?? "PEN";
  try {
    const [row] = await getDb()
      .insert(schema.eventType)
      .values({
        id: newId("eventType"),
        organizationId,
        name: input.name,
        slug,
        description: input.description ?? null,
        color: input.color ?? null,
        status: input.status,
        modality: input.modality,
        locationText: input.locationText ?? null,
        meetingUrl: input.meetingUrl ?? null,
        callPhone: input.callPhone ?? null,
        durationMinutes: input.durationMinutes,
        bufferBeforeMinutes: input.bufferBeforeMinutes,
        bufferAfterMinutes: input.bufferAfterMinutes,
        minNoticeMinutes: input.minNoticeMinutes,
        maxAdvanceDays: input.maxAdvanceDays,
        dailyBookingLimit: input.dailyBookingLimit ?? null,
        assignmentMode: input.assignmentMode,
        staffId: input.assignmentMode === "specific" ? (input.staffId ?? null) : null,
        serviceId: input.serviceId ?? null,
        pricingMode: input.pricingMode,
        priceCents: input.priceCents,
        currency: currency.slice(0, 3).toUpperCase(),
        questions: input.questions,
        allowClientCancel: input.allowClientCancel,
        allowClientReschedule: input.allowClientReschedule,
        selfServiceCutoffMinutes: input.selfServiceCutoffMinutes,
        paymentInstructions: input.paymentInstructions ?? null,
        paymentHoldMinutes: input.paymentHoldMinutes,
        coverMediaId: input.coverMediaId ?? null,
        customHours: input.customHours ?? null,
      })
      .returning();
    return (await toDtos(organizationId, [row!]))[0]!;
  } catch (err) {
    if (isUniqueViolation(err)) throw new EventTypeError("slug_taken", "Ya tienes un evento con ese enlace.", "slug");
    throw err;
  }
}

export async function updateEventType(organizationId: string, id: string, patch: EventTypePatch): Promise<EventTypeDto> {
  const current = await loadEventRow(organizationId, id);
  if (!current) throw new EventTypeError("not_found", "Ese evento no existe.");
  // El resultado FUSIONADO tiene que ser coherente (p. ej. pasar a «específico» exige elegir a la persona).
  const merged = { ...current, ...patch };
  const assignmentMode = merged.assignmentMode;
  const staffId = assignmentMode === "specific" ? (merged.staffId ?? null) : null;
  const issues = eventRuleIssues({ assignmentMode, staffId, pricingMode: merged.pricingMode, priceCents: merged.priceCents });
  if (issues[0]) throw new EventTypeError("invalid", issues[0].message, issues[0].path);
  await assertRefs(organizationId, {
    staffId: patch.staffId !== undefined || patch.assignmentMode !== undefined ? staffId : null,
    serviceId: patch.serviceId,
    coverMediaId: patch.coverMediaId,
  });
  if (patch.slug && patch.slug !== current.slug) {
    const [clash] = await getDb()
      .select({ id: schema.eventType.id })
      .from(schema.eventType)
      .where(scoped(schema.eventType.organizationId, organizationId, eq(schema.eventType.slug, patch.slug)))
      .limit(1);
    if (clash) throw new EventTypeError("slug_taken", "Ya tienes un evento con ese enlace.", "slug");
  }
  try {
    await getDb()
      .update(schema.eventType)
      .set({
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.slug !== undefined && { slug: patch.slug }),
        ...(patch.description !== undefined && { description: patch.description }),
        ...(patch.color !== undefined && { color: patch.color }),
        ...(patch.status !== undefined && { status: patch.status }),
        ...(patch.modality !== undefined && { modality: patch.modality }),
        ...(patch.locationText !== undefined && { locationText: patch.locationText }),
        ...(patch.meetingUrl !== undefined && { meetingUrl: patch.meetingUrl }),
        ...(patch.callPhone !== undefined && { callPhone: patch.callPhone }),
        ...(patch.durationMinutes !== undefined && { durationMinutes: patch.durationMinutes }),
        ...(patch.bufferBeforeMinutes !== undefined && { bufferBeforeMinutes: patch.bufferBeforeMinutes }),
        ...(patch.bufferAfterMinutes !== undefined && { bufferAfterMinutes: patch.bufferAfterMinutes }),
        ...(patch.minNoticeMinutes !== undefined && { minNoticeMinutes: patch.minNoticeMinutes }),
        ...(patch.maxAdvanceDays !== undefined && { maxAdvanceDays: patch.maxAdvanceDays }),
        ...(patch.dailyBookingLimit !== undefined && { dailyBookingLimit: patch.dailyBookingLimit }),
        ...((patch.assignmentMode !== undefined || patch.staffId !== undefined) && { assignmentMode, staffId }),
        ...(patch.serviceId !== undefined && { serviceId: patch.serviceId }),
        ...(patch.pricingMode !== undefined && { pricingMode: patch.pricingMode }),
        ...(patch.priceCents !== undefined && { priceCents: patch.priceCents }),
        ...(patch.currency !== undefined && { currency: patch.currency }),
        ...(patch.questions !== undefined && { questions: patch.questions }),
        ...(patch.allowClientCancel !== undefined && { allowClientCancel: patch.allowClientCancel }),
        ...(patch.allowClientReschedule !== undefined && { allowClientReschedule: patch.allowClientReschedule }),
        ...(patch.selfServiceCutoffMinutes !== undefined && { selfServiceCutoffMinutes: patch.selfServiceCutoffMinutes }),
        ...(patch.paymentInstructions !== undefined && { paymentInstructions: patch.paymentInstructions }),
        ...(patch.paymentHoldMinutes !== undefined && { paymentHoldMinutes: patch.paymentHoldMinutes }),
        ...(patch.coverMediaId !== undefined && { coverMediaId: patch.coverMediaId }),
        ...(patch.customHours !== undefined && { customHours: patch.customHours }),
        updatedAt: new Date(),
      })
      .where(scoped(schema.eventType.organizationId, organizationId, eq(schema.eventType.id, id)));
  } catch (err) {
    if (isUniqueViolation(err)) throw new EventTypeError("slug_taken", "Ya tienes un evento con ese enlace.", "slug");
    throw err;
  }
  return (await getEventType(organizationId, id))!;
}

/** Borra el tipo de evento. Las citas ya reservadas se conservan (`booking.event_type_id` queda en null). */
export async function deleteEventType(organizationId: string, id: string): Promise<boolean> {
  const rows = await getDb()
    .delete(schema.eventType)
    .where(scoped(schema.eventType.organizationId, organizationId, eq(schema.eventType.id, id)))
    .returning({ id: schema.eventType.id });
  return rows.length > 0;
}

/** Slug sugerido para un nombre (lo usa el panel sin ir al servidor; aquí por simetría de pruebas). */
export const suggestSlug = slugify;

/* ============================================================ Público (enlace del evento) */

/** Lo que el visitante ve del evento. Nada de ids internos ni de reglas privadas del negocio. */
export type PublicEvent = {
  name: string;
  slug: string;
  description: string | null;
  color: string | null;
  modality: EventModality;
  modalityLabel: string;
  locationText: string | null;
  callPhone: string | null;
  durationMinutes: number;
  /** Paso B: portada opcional (URL de la biblioteca de Medios; nunca el id interno). */
  coverUrl: string | null;
  /** Paso C: el servicio del catálogo al que corresponde el evento (solo el nombre). */
  serviceName: string | null;
  /** El precio del servicio del catálogo ya formateado («S/ 25.00» o «Precio a consultar»); `null` sin servicio. Informativo: lo que cobra la reserva es `pricing`. */
  servicePriceText: string | null;
  /** El precio del servicio en números (`variable` = a consultar): para sumar el total con los extras. */
  servicePrice: { cents: number; variable: boolean } | null;
  /** «Extras disponibles»: otros servicios que se pueden sumar a la reserva (vacío = ninguno). */
  extras: PublicExtra[];
  /** Lo que se le cobra al reservar (`free` = nada). Con cobro, la reserva queda pendiente de pago hasta que se confirme. */
  pricing: { mode: EventRow["pricingMode"]; priceCents: number; currency: string };
  maxAdvanceDays: number;
  /** Paso 2: el formulario dinámico (definición y reglas; el navegador evalúa lo visible, el servidor lo revalida). */
  questions: EventQuestion[];
};

export type PublicEventContext = {
  organizationId: string;
  organizationName: string;
  timezone: string;
  event: PublicEvent;
  /** Para la lógica de reserva (no sale al navegador). */
  row: EventRow;
};

export type PublicEventLookup =
  | { ok: true; ctx: PublicEventContext }
  | { ok: false; reason: "not_found" | "paused" | "unavailable" };

/**
 * Resuelve `/reservar/<org>/<evento>`. Un evento en pausa, de una organización sin agenda en su plan o con la
 * suscripción cortada NO se reserva: el visitante ve «no disponible», sin saber por qué.
 */
export async function resolvePublicEvent(orgSlug: string, eventSlug: string): Promise<PublicEventLookup> {
  const db = getDb();
  const [org] = await db
    .select({ id: schema.organization.id, name: schema.organization.name, metadata: schema.organization.metadata })
    .from(schema.organization)
    .where(sql`lower(${schema.organization.slug}) = ${orgSlug.toLowerCase()}`)
    .limit(1);
  if (!org) return { ok: false, reason: "not_found" };
  const wantedSlug = eventSlug.toLowerCase();
  let [row] = await db
    .select()
    .from(schema.eventType)
    .where(scoped(schema.eventType.organizationId, org.id, eq(schema.eventType.slug, wantedSlug)))
    .limit(1);
  // El evento interno de un servicio se crea (o se pone al día) al abrirlo, solo si el servicio se puede reservar.
  const implicitServiceId = serviceIdOfImplicitSlug(wantedSlug);
  if (implicitServiceId) {
    const [access0, inactive0] = await Promise.all([getPlanAccess(org.id).catch(() => null), subscriptionInactive(org.id).catch(() => null)]);
    if (inactive0 || (access0 && !access0.unrestricted && !access0.modules.includes("agenda"))) return { ok: false, reason: "unavailable" };
    row = (await ensureImplicitEvent(org.id, implicitServiceId, row)) ?? undefined;
  }
  if (!row) return { ok: false, reason: "not_found" };
  if (row.status !== "active") return { ok: false, reason: "paused" };
  // Paso C: con un servicio vinculado, si se desactivó o archivó el evento deja de recibir reservas nuevas.
  const [service] = row.serviceId
    ? await db
        .select({ name: schema.service.name, active: schema.service.active, deletedAt: schema.service.deletedAt, priceCents: schema.service.priceCents, priceMode: schema.service.priceMode })
        .from(schema.service)
        .where(scoped(schema.service.organizationId, org.id, eq(schema.service.id, row.serviceId)))
        .limit(1)
    : [];
  if (eventProblem(row, serviceStatusOf(service))) return { ok: false, reason: "unavailable" };
  const [access, inactive] = await Promise.all([
    getPlanAccess(org.id).catch(() => null),
    subscriptionInactive(org.id).catch(() => null),
  ]);
  if (inactive || (access && !access.unrestricted && !access.modules.includes("agenda"))) {
    return { ok: false, reason: "unavailable" };
  }
  const settings = await getSettings(org.id);
  return {
    ok: true,
    ctx: {
      organizationId: org.id,
      organizationName: publicBusinessName(org.name, (parseOrgMetadata(org.metadata).branding as Parameters<typeof publicBusinessName>[1]) ?? null),
      timezone: settings.timezone,
      row,
      event: {
        name: row.name,
        slug: row.slug,
        description: row.description,
        color: row.color,
        modality: row.modality,
        modalityLabel: MODALITY_LABEL[row.modality],
        locationText: row.modality === "in_person" ? row.locationText : null,
        callPhone: row.modality === "call_whatsapp" ? row.callPhone : null,
        durationMinutes: row.durationMinutes,
        coverUrl: coverUrlOf(row.coverMediaId),
        serviceName: service?.name ?? null,
        servicePriceText: service ? priceLabel(service.priceMode, service.priceCents, row.currency) : null,
        servicePrice: service ? { cents: service.priceMode === "variable" ? 0 : service.priceCents, variable: service.priceMode === "variable" } : null,
        extras: row.serviceId ? await publicExtrasOf(org.id, row.serviceId, row.currency) : [],
        pricing: { mode: row.pricingMode, priceCents: row.priceCents, currency: row.currency },
        maxAdvanceDays: row.maxAdvanceDays,
        questions: row.questions ?? [],
      },
    },
  };
}

/**
 * Aplica los «extras» elegidos al contexto: la duración de la reserva suma la de cada extra (por cantidad), así los
 * huecos y la cita usan el tiempo real. Se valida contra lo que el servicio ofrece HOY. `error` = mensaje para el visitante.
 */
export function withExtras(ctx: PublicEventContext, picks: Record<string, number>): { ok: true; ctx: PublicEventContext; note: string | null } | { ok: false; error: string } {
  if (Object.keys(picks).length === 0) return { ok: true, ctx, note: null };
  const r = resolvePicks(ctx.event.extras, picks);
  if (r.unknown.length > 0) return { ok: false, error: "Alguno de los extras elegidos ya no está disponible. Revisa tu selección." };
  const minutes = ctx.row.durationMinutes + r.minutes;
  if (minutes > BOOKING_MAX_MINUTES) return { ok: false, error: "Con esos extras la cita dura demasiado. Quita alguno." };
  return { ok: true, ctx: { ...ctx, row: { ...ctx.row, durationMinutes: minutes }, event: { ...ctx.event, durationMinutes: minutes } }, note: extrasNote(r.lines) };
}

export type PublicDay = { date: string; slots: { startUtc: string; time: string }[] };

/**
 * Los días con huecos libres REALES de un evento, en la zona del negocio y con la hora en 12 h («2:30 p.m.»).
 * `fromISO`/`toISO` son días del negocio; se recortan a [hoy, hoy + ventana máxima del evento] y a 62 días.
 */
export async function eventAvailability(
  ctx: Pick<PublicEventContext, "row" | "organizationId" | "timezone">,
  range: { fromISO?: string; toISO?: string },
  now: Date = new Date(),
  /** Paso 3: al reprogramar, la propia cita no se bloquea a sí misma ni cuenta contra el tope diario. */
  opts: { excludeBookingId?: string; /** Solo eventos de asignación automática: ya validado con `eventStaffOptions`. */ staffId?: string | null } = {}
): Promise<{ timezone: string; today: string; lastDay: string; days: PublicDay[] }> {
  const { row, organizationId, timezone } = ctx;
  const settings = await getSettings(organizationId);
  const today = todayInTz(now, timezone);
  const lastDay = lastBookableDay(now, timezone, row.maxAdvanceDays);
  const from = range.fromISO && range.fromISO > today ? range.fromISO : today;
  const capTo = addDaysISO(from, PUBLIC_RANGE_MAX_DAYS - 1);
  let to = range.toISO && range.toISO < lastDay ? range.toISO : lastDay;
  if (to > capTo) to = capTo;
  if (to < from) return { timezone, today, lastDay, days: [] };

  const slots = await computeAvailability(organizationId, {
    now,
    fromISO: from,
    toISO: to,
    // El aviso mínimo es del EVENTO (en minutos); `computeAvailability` lo lee de los ajustes que se le pasan.
    // Paso C: con días/horas propios, el motor trabaja con lo que el negocio abre Y el evento permite.
    settings: { ...settings, weeklyHours: intersectHours(settings.weeklyHours, row.customHours), minNoticeHours: row.minNoticeMinutes / 60, maxDaysAhead: row.maxAdvanceDays },
    durationMinutes: row.durationMinutes,
    serviceId: row.serviceId,
    staffId: row.assignmentMode === "specific" ? row.staffId : (opts.staffId ?? null),
    bufferBeforeMinutes: row.bufferBeforeMinutes,
    bufferAfterMinutes: row.bufferAfterMinutes,
    ...(opts.excludeBookingId ? { excludeBookingId: opts.excludeBookingId } : {}),
  });

  const byDay = new Map<string, PublicDay>();
  for (const s of slots) {
    const date = dayIsoInTz(new Date(s.startUtc), timezone);
    if (date > lastDay) continue;
    const day = byDay.get(date) ?? { date, slots: [] };
    day.slots.push({ startUtc: s.startUtc, time: format12h(s.startUtc, timezone) });
    byDay.set(date, day);
  }

  // Tope diario: los días que ya llegaron al límite no se ofrecen (al reservar se vuelve a comprobar con candado).
  if (row.dailyBookingLimit != null && byDay.size > 0) {
    const start = zonedWallClockToUtc(from, "00:00", timezone);
    const end = zonedWallClockToUtc(addDaysISO(to, 1), "00:00", timezone);
    if (start && end) {
      const taken = await getDb()
        .select({ scheduledAt: schema.booking.scheduledAt })
        .from(schema.booking)
        .where(
          scoped(
            schema.booking.organizationId,
            organizationId,
            and(
              eq(schema.booking.eventTypeId, row.id),
              eq(schema.booking.kind, "session"),
              eq(schema.booking.isTest, false),
              // Paso 4: una reserva esperando su pago (retención vigente) cuenta contra el tope diario.
              or(
                inArray(schema.booking.status, ["agendada", "realizada"]),
                and(eq(schema.booking.status, "pendiente_pago"), gt(schema.booking.holdExpiresAt, now))
              ),
              gte(schema.booking.scheduledAt, start),
              lt(schema.booking.scheduledAt, end),
              opts.excludeBookingId ? ne(schema.booking.id, opts.excludeBookingId) : undefined
            )
          )
        );
      const perDay = new Map<string, number>();
      for (const t of taken) {
        const d = dayIsoInTz(t.scheduledAt, timezone);
        perDay.set(d, (perDay.get(d) ?? 0) + 1);
      }
      for (const [d, n] of perDay) if (n >= row.dailyBookingLimit) byDay.delete(d);
    }
  }

  return { timezone, today, lastDay, days: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

/* ============================================================ Selector de profesional (reserva pública) */

export type PublicStaffOption = { id: string; name: string; photoUrl: string | null };

/** Quién atiende el evento de cara al visitante: una persona fija, o un equipo entre el que puede elegir. */
export type PublicStaffInfo = { fixed: PublicStaffOption | null; choosable: PublicStaffOption[] };

const staffPhotoUrl = (mediaId: string | null): string | null => (mediaId ? `/api/medios/${mediaId}/archivo` : null);

/**
 * Las personas que el visitante puede elegir: solo en eventos de asignación automática, solo profesionales activos que
 * «reciben citas» y, si el servicio del evento se limitó a ciertas personas, solo ellas. Todo por `scoped()`.
 */
export async function eventStaffInfo(ctx: Pick<PublicEventContext, "row" | "organizationId">): Promise<PublicStaffInfo> {
  const { row, organizationId } = ctx;
  const db = getDb();
  if (row.assignmentMode === "specific") {
    if (!row.staffId) return { fixed: null, choosable: [] };
    const [one] = await db
      .select({ id: schema.staff.id, name: schema.staff.name, imageMediaId: schema.staff.imageMediaId })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.id, row.staffId), eq(schema.staff.active, true)))
      .limit(1);
    return { fixed: one ? { id: one.id, name: one.name, photoUrl: staffPhotoUrl(one.imageMediaId) } : null, choosable: [] };
  }
  const [members, providers] = await Promise.all([
    db
      .select({ id: schema.staff.id, name: schema.staff.name, imageMediaId: schema.staff.imageMediaId })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.active, true), eq(schema.staff.acceptsBookings, true)))
      .orderBy(asc(schema.staff.createdAt)),
    row.serviceId
      ? db
          .select({ staffId: schema.serviceStaff.staffId })
          .from(schema.serviceStaff)
          .where(scoped(schema.serviceStaff.organizationId, organizationId, eq(schema.serviceStaff.serviceId, row.serviceId)))
      : Promise.resolve([] as { staffId: string }[]),
  ]);
  const allowed = providers.length > 0 ? new Set(providers.map((p) => p.staffId)) : null;
  return {
    fixed: null,
    choosable: members.filter((m) => !allowed || allowed.has(m.id)).map((m) => ({ id: m.id, name: m.name, photoUrl: staffPhotoUrl(m.imageMediaId) })),
  };
}

export type PublicStaffAvailability = {
  day: string;
  /** Estado de «Cualquiera disponible» ese día. */
  any: { status: Exclude<StaffStatus, "later"> };
  staff: (PublicStaffOption & { status: StaffStatus; /** Primera hora libre ese día, en 12 h. */ time: string | null })[];
};

/**
 * La disponibilidad REAL de cada profesional elegible para UN día (y, si ya se eligió, para esa hora). Un solo cálculo
 * de la agenda: los huecos ya traen quiénes los pueden tomar, así que el estado de cada persona sale de ahí.
 */
export async function eventStaffAvailability(
  ctx: Pick<PublicEventContext, "row" | "organizationId" | "timezone">,
  dayISO: string,
  chosenStartUtc: string | null,
  now: Date = new Date()
): Promise<PublicStaffAvailability> {
  const { row, organizationId, timezone } = ctx;
  const info = await eventStaffInfo(ctx);
  const people = info.choosable;
  const today = todayInTz(now, timezone);
  const lastDay = lastBookableDay(now, timezone, row.maxAdvanceDays);
  const empty = (): PublicStaffAvailability => ({
    day: dayISO,
    any: { status: "none" },
    staff: people.map((p) => ({ ...p, status: "none" as const, time: null })),
  });
  if (dayISO < today || dayISO > lastDay || people.length === 0) return empty();
  const settings = await getSettings(organizationId);
  const slots = await computeBookableSlots(organizationId, {
    now,
    fromISO: dayISO,
    toISO: dayISO,
    settings: { ...settings, weeklyHours: intersectHours(settings.weeklyHours, row.customHours), minNoticeHours: row.minNoticeMinutes / 60, maxDaysAhead: row.maxAdvanceDays },
    durationMinutes: row.durationMinutes,
    serviceId: row.serviceId,
    staffId: null,
    bufferBeforeMinutes: row.bufferBeforeMinutes,
    bufferAfterMinutes: row.bufferAfterMinutes,
  });
  const onDay = slots.filter((s) => dayIsoInTz(new Date(s.startUtc), timezone) === dayISO);
  return {
    day: dayISO,
    any: { status: anyoneAvailable(onDay, chosenStartUtc) ? "available" : "none" },
    staff: people.map((p) => {
      const v = staffStatusFor({ staffId: p.id, slots: onDay, chosenStartUtc });
      return { ...p, status: v.status, time: v.firstUtc ? format12h(v.firstUtc, timezone) : null };
    }),
  };
}

/** Las reglas del evento tal como las entiende `createSessionBooking`. */
export function eventBookingRules(row: EventRow): EventBookingRules {
  const connectorless = row.modality !== "video_call" || !!row.meetingUrl;
  return {
    eventTypeId: row.id,
    bufferBeforeMinutes: row.bufferBeforeMinutes,
    bufferAfterMinutes: row.bufferAfterMinutes,
    minNoticeMinutes: row.minNoticeMinutes,
    maxAdvanceDays: row.maxAdvanceDays,
    dailyBookingLimit: row.dailyBookingLimit,
    customHours: row.customHours ?? null,
    delivery: connectorless
      ? { kind: "skip", meetingLink: row.modality === "video_call" ? row.meetingUrl : null }
      : { kind: "connector" },
  };
}

export type PublicBooking = {
  eventName: string;
  label: string;
  startUtc: string;
  time: string;
  durationMinutes: number;
  modality: EventModality;
  modalityLabel: string;
  locationText: string | null;
  callPhone: string | null;
  meetingLink: string | null;
  /** Videollamada con el conector del negocio y el enlace aún no llegó: se le avisará. */
  linkPending: boolean;
  timezone: string;
  /** Paso 3: la página (relativa) donde el cliente ve, reprograma o cancela su cita. Es su llave: no se comparte. */
  managePath: string;
  /** ¿Este evento le deja cambiar algo por su cuenta? (si no, se le dice que escriba al negocio) */
  canSelfManage: boolean;
  /** Hasta cuándo, en palabras («hasta 1 día antes»). */
  selfServiceNotice: string;
  /**
   * Paso 4: `false` = el evento cobra y la reserva solo RETIENE el hueco hasta que se pague (`payment.holdExpiresAt`); la
   * cita se confirma (y salen las confirmaciones) cuando el negocio confirma el pago. Un evento gratis siempre es `true`.
   */
  confirmed: boolean;
  payment: PublicPayment | null;
};

/**
 * Reserva el hueco: crea o vincula al contacto (por su WhatsApp) y agenda con el motor, con origen `booking_link` y el
 * `eventTypeId`. `BookingError` si el hueco ya no está (`slot_taken`), el día se llenó (`day_full`) o la hora no vale.
 */
export async function bookPublicEvent(
  ctx: PublicEventContext,
  startUtc: string,
  visitor: VisitorInput,
  now: Date = new Date(),
  answers: unknown = {},
  /** Profesional elegido (solo asignación automática); se valida contra los elegibles, nunca se confía en el navegador. */
  chosenStaffId: string | null = null,
  /** Nota con los «extras» elegidos (ya validados por `withExtras`). */
  extrasText: string | null = null
): Promise<PublicBooking> {
  const { row, organizationId } = ctx;
  if (chosenStaffId && row.assignmentMode !== "specific") {
    const { choosable } = await eventStaffInfo(ctx);
    if (!choosable.some((p) => p.id === chosenStaffId)) {
      throw new BookingError("invalid", "Ese profesional ya no está disponible para este servicio. Elige otro o «Cualquiera».");
    }
  }

  // Paso 2: el formulario se revalida con la definición VIGENTE ANTES de tocar nada (ni contacto ni cita).
  const form = resolveForm(row.questions ?? [], answers);
  if (!form.ok) throw new EventFormError(form.errors);

  const { contact, isNew } = await getOrCreateContactByIdentity(organizationId, {
    identity: visitor.phone,
    phone: visitor.phone,
    waUserId: null,
    profileName: visitor.name,
  });
  if (isNew) {
    await getDb()
      .update(schema.contact)
      .set({ source: "otro", updatedAt: new Date() })
      .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, contact.id)));
    // Sin lead, el contacto sería invisible en el Pipeline: la reserva es una «consulta» más del embudo.
    await createLeadForContact({ organizationId, contactId: contact.id, source: "sistema" }).catch((err) =>
      console.warn(`[reservas] no pude crear el lead del contacto: ${err}`)
    );
  }

  // Paso 4: un evento que cobra retiene el hueco hasta que se pague; uno gratis se confirma al instante, como siempre.
  const charge = chargeFor(row);
  const notes = [
    `Reserva por enlace: ${row.name}`,
    visitor.email ? `Correo: ${visitor.email}` : null,
    extrasText,
    visitor.notes ? `Notas del cliente: ${visitor.notes}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const result = await createSessionBooking({
    organizationId,
    startUtc,
    source: "booking_link",
    eventRules: eventBookingRules(row),
    contactId: contact.id,
    staffId: row.assignmentMode === "specific" ? row.staffId : chosenStaffId,
    serviceId: row.serviceId,
    durationMinutes: row.durationMinutes,
    notes,
    formAnswers: form.items,
    requireOffer: false,
    now,
    ...(charge && { payment: { ...charge, holdMinutes: row.paymentHoldMinutes } }),
  });

  const paymentView: PublicPayment | null = charge
    ? {
        status: "pending",
        mode: charge.mode,
        modeLabel: PAYMENT_MODE_LABEL[charge.mode],
        amountCents: charge.amountCents,
        currency: charge.currency,
        amountLabel: moneyLabel(charge.amountCents, charge.currency),
        instructions: row.paymentInstructions,
        holdExpiresAt: (result.booking.holdExpiresAt ?? holdExpiry(now, row.paymentHoldMinutes)).toISOString(),
        reference: null,
      }
    : null;

  return {
    confirmed: !result.paymentPending,
    payment: paymentView,
    eventName: row.name,
    label: result.label,
    startUtc: result.booking.scheduledAt.toISOString(),
    time: format12h(result.booking.scheduledAt, ctx.timezone),
    durationMinutes: row.durationMinutes,
    modality: row.modality,
    modalityLabel: MODALITY_LABEL[row.modality],
    locationText: row.modality === "in_person" ? row.locationText : null,
    callPhone: row.modality === "call_whatsapp" ? row.callPhone : null,
    meetingLink: result.meetingLink,
    linkPending: result.linkPending,
    timezone: ctx.timezone,
    managePath: `/cita/${encodeURIComponent(signManageToken(result.booking.id))}`,
    canSelfManage: row.allowClientCancel || row.allowClientReschedule,
    selfServiceNotice: row.selfServiceCutoffMinutes <= 0 ? "hasta que empiece" : `hasta ${minutesLabel(row.selfServiceCutoffMinutes)} antes`,
  };
}

/** Un servicio del catálogo tal como se ofrece al vincular un evento (con lo que se puede heredar). */
export type EventServiceRef = { id: string; name: string; durationMinutes: number | null; priceCents: number; priceMode: "fixed" | "variable" };

/** Las personas y los servicios que el panel ofrece al configurar un evento (solo vigentes, solo de este negocio). */
export async function listEventRefs(
  organizationId: string
): Promise<{ staff: { id: string; name: string }[]; services: EventServiceRef[]; profile: { address: string; phone: string }; slotMinutes: number }> {
  const db = getDb();
  const [staff, services, profile, settings] = await Promise.all([
    db
      .select({ id: schema.staff.id, name: schema.staff.name })
      .from(schema.staff)
      .where(scoped(schema.staff.organizationId, organizationId, eq(schema.staff.active, true)))
      .orderBy(asc(schema.staff.name)),
    db
      .select({ id: schema.service.id, name: schema.service.name, durationMinutes: schema.service.durationMinutes, priceCents: schema.service.priceCents, priceMode: schema.service.priceMode })
      .from(schema.service)
      .where(
        scoped(
          schema.service.organizationId,
          organizationId,
          eq(schema.service.active, true),
          eq(schema.service.isOther, false),
          sql`${schema.service.deletedAt} is null`
        )
      )
      .orderBy(asc(schema.service.name)),
    getBusinessProfile(organizationId),
    getSettings(organizationId),
  ]);
  const defaults = profileDefaults(profile);
  // Lo que el Perfil aporta a un evento NUEVO (sede y teléfono); editarlo en el evento no cambia el Perfil.
  // `slotMinutes`: lo que dura un servicio que no trae duración propia (Ajustes → Agenda).
  return {
    staff,
    services,
    profile: { address: defaults.address.slice(0, EVENT_LIMITS.location), phone: defaults.phone.slice(0, EVENT_LIMITS.callPhone) },
    slotMinutes: settings.slotMinutes,
  };
}

/**
 * El enlace público necesita el `slug` de la organización. Las que nacieron sin uno lo reciben aquí, una sola vez,
 * a partir de su nombre (con sufijo si ya está tomado). Nunca cambia uno existente: los enlaces ya compartidos no se rompen.
 */
export async function ensureOrganizationSlug(organizationId: string): Promise<string> {
  const db = getDb();
  const [org] = await db
    .select({ name: schema.organization.name, slug: schema.organization.slug })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  if (!org) throw new EventTypeError("not_found", "Organización no encontrada.");
  if (org.slug) return org.slug;
  const base = slugify(org.name) || "negocio";
  for (let n = 1; n < 50; n++) {
    const candidate = n === 1 ? base : `${base.slice(0, 55)}-${n}`;
    const updated = await db
      .update(schema.organization)
      .set({ slug: candidate })
      .where(sql`${schema.organization.id} = ${organizationId} and ${schema.organization.slug} is null`)
      .returning({ slug: schema.organization.slug })
      .catch((err) => {
        if (isUniqueViolation(err)) return null;
        throw err;
      });
    if (updated?.[0]) return updated[0].slug!;
    if (updated && updated.length === 0) {
      // Otra petición se nos adelantó: se lee el que quedó.
      const [again] = await db.select({ slug: schema.organization.slug }).from(schema.organization).where(eq(schema.organization.id, organizationId)).limit(1);
      if (again?.slug) return again.slug;
    }
  }
  throw new EventTypeError("invalid", "No se pudo crear el enlace del negocio.");
}
