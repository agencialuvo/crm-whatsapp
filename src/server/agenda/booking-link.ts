import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { getEnv } from "@/lib/env";
import { MODALITY_LABEL } from "@/lib/event-types";
import type { BookingLinkRunContext } from "@/lib/booking-manage";

/**
 * Enlaces de reserva (Paso 3) — lo que comparten la creación, la reprogramación y la autogestión de una cita por enlace:
 * el enlace opaco de gestión, el historial de cambios y los datos que se le prestan a las automatizaciones.
 * No importa `service.ts` (es el servicio quien lo usa).
 */

type BookingRow = typeof schema.booking.$inferSelect;

/* ============================================================ Enlace de gestión (token opaco) */

/**
 * El enlace de gestión es `<id de la cita>.<firma>`: la firma es un HMAC con el secreto de la instancia, así que nadie
 * puede armar el de otra cita (aunque conozca su id) y no hace falta guardar nada: el servidor lo recalcula cuando
 * lo necesita (por ejemplo, para ponerlo en un recordatorio). Se compara en tiempo constante.
 */
const TOKEN_CONTEXT = "booking-manage:v1";

function signature(bookingId: string): string {
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET).update(`${TOKEN_CONTEXT}:${bookingId}`).digest("base64url");
}

export function signManageToken(bookingId: string): string {
  return `${bookingId}.${signature(bookingId)}`;
}

/** El id de la cita si la firma es válida; `null` si no (forma rara, firma ajena, vacío…). */
export function verifyManageToken(token: string): string | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
  const expected = Buffer.from(signature(id));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return id;
}

/** La dirección completa que se le entrega al cliente. */
export function manageUrl(bookingId: string): string {
  return `${getEnv().APP_BASE_URL.replace(/\/+$/, "")}/cita/${encodeURIComponent(signManageToken(bookingId))}`;
}

/* ============================================================ Historial de cambios */

export type ChangeKind = "created" | "rescheduled" | "cancelled";
export type ChangeActor = "client" | "team" | "system";

type Writer = Pick<ReturnType<typeof getDb>, "insert">;

/** Anota un cambio de la cita. Nunca lanza: el historial no puede costarle la operación al cliente. */
export async function logBookingChange(
  input: {
    organizationId: string;
    bookingId: string;
    kind: ChangeKind;
    actor: ChangeActor;
    fromAt?: Date | null;
    toAt?: Date | null;
  },
  db: Writer = getDb()
): Promise<void> {
  try {
    await db.insert(schema.bookingChange).values({
      id: newId("bookingChange"),
      organizationId: input.organizationId,
      bookingId: input.bookingId,
      kind: input.kind,
      actor: input.actor,
      fromAt: input.fromAt ?? null,
      toAt: input.toAt ?? null,
    });
  } catch (err) {
    console.warn(`[agenda] no pude anotar el cambio de la cita: ${err instanceof Error ? err.message : "error"}`);
  }
}

export type BookingChangeItem = {
  kind: ChangeKind;
  actor: ChangeActor;
  fromAt: string | null;
  toAt: string | null;
  createdAt: string;
};

/** El historial de una cita, del más viejo al más nuevo. */
export async function listBookingChanges(organizationId: string, bookingId: string): Promise<BookingChangeItem[]> {
  const rows = await getDb()
    .select()
    .from(schema.bookingChange)
    .where(scoped(schema.bookingChange.organizationId, organizationId, eq(schema.bookingChange.bookingId, bookingId)))
    .orderBy(asc(schema.bookingChange.createdAt), asc(schema.bookingChange.id));
  return rows.map((r) => ({
    kind: r.kind,
    actor: r.actor,
    fromAt: r.fromAt ? r.fromAt.toISOString() : null,
    toAt: r.toAt ? r.toAt.toISOString() : null,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** Cuántas veces la movió ya el propio cliente (para el tope de cambios por su cuenta). */
export async function clientRescheduleCount(organizationId: string, bookingId: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.bookingChange)
    .where(
      scoped(
        schema.bookingChange.organizationId,
        organizationId,
        and(
          eq(schema.bookingChange.bookingId, bookingId),
          eq(schema.bookingChange.kind, "rescheduled"),
          eq(schema.bookingChange.actor, "client")
        )
      )
    );
  return row?.n ?? 0;
}

/* ============================================================ Datos para mensajes y automatizaciones */

/**
 * Lo que una cita por enlace le presta a la confirmación y a los recordatorios (`context.bookingLink` de la ejecución):
 * evento, modalidad, lugar, enlace de la reunión, profesional, enlace de gestión y las respuestas del formulario.
 * `null` si la cita no vino de un tipo de evento. Nunca lanza.
 */
export async function bookingLinkContextFor(
  booking: Pick<BookingRow, "id" | "organizationId" | "eventTypeId" | "staffId" | "meetingLink" | "formAnswers">
): Promise<BookingLinkRunContext | null> {
  if (!booking.eventTypeId) return null;
  try {
    const db = getDb();
    const [event] = await db
      .select({
        name: schema.eventType.name,
        modality: schema.eventType.modality,
        locationText: schema.eventType.locationText,
        callPhone: schema.eventType.callPhone,
      })
      .from(schema.eventType)
      .where(scoped(schema.eventType.organizationId, booking.organizationId, eq(schema.eventType.id, booking.eventTypeId)))
      .limit(1);
    if (!event) return null;
    let staffName = "";
    if (booking.staffId) {
      const [st] = await db
        .select({ name: schema.staff.name })
        .from(schema.staff)
        .where(scoped(schema.staff.organizationId, booking.organizationId, eq(schema.staff.id, booking.staffId)))
        .limit(1);
      staffName = st?.name ?? "";
    }
    const place = event.modality === "in_person" ? (event.locationText ?? "") : event.modality === "call_whatsapp" ? (event.callPhone ?? "") : "";
    return {
      eventName: event.name,
      modalityLabel: MODALITY_LABEL[event.modality],
      place,
      meetingLink: booking.meetingLink ?? "",
      staffName,
      manageUrl: manageUrl(booking.id),
      answers: (booking.formAnswers ?? []).map((a) => `${a.label}: ${a.display}`).join("\n"),
    };
  } catch (err) {
    console.warn(`[agenda] no pude armar los datos de la cita por enlace: ${err instanceof Error ? err.message : "error"}`);
    return null;
  }
}
