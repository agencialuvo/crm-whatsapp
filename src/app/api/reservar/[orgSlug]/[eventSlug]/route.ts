import { PUBLIC_BODY_LIMIT, readJsonLimited } from "@/lib/read-json";
import { apiError } from "@/lib/api";
import { publicBookSchema } from "@/lib/event-types";
import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { isIsoDate } from "@/lib/time/calendar";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { bookPublicEvent, eventAvailability, EventFormError, eventStaffAvailability, eventStaffInfo, resolvePublicEvent, withExtras } from "@/server/agenda/event-types";
import { parsePicksParam } from "@/lib/service-extras";
import { BookingError } from "@/server/agenda/service";
import { bookingErrorResponse } from "@/server/agenda/http";

export const dynamic = "force-dynamic";

/**
 * Enlaces de reserva — la API PÚBLICA de un evento (sin sesión: el enlace es la puerta). Sin la bandera `AGENDA`
 * no existe (404). Un evento que no existe, está en pausa o no puede atender responde lo mismo: 404, sin pistas.
 *
 *  - GET  `?from=AAAA-MM-DD&to=AAAA-MM-DD`: el evento y los días con huecos libres reales (hora del negocio, 12 h).
 *  - GET  `?extras=<id>:<n>,…`: suma los «Extras disponibles» elegidos (su duración cambia los huecos).
 *  - GET  `?staff=<id>`: los huecos de ESA persona (solo eventos de asignación automática; un id que no es elegible → 422).
 *  - GET  `?staffStatus=1&day=AAAA-MM-DD[&slot=<instante>]`: el estado real de cada profesional ese día (y a esa hora).
 *  - POST `{ startUtc, visitor, staffId? }`: reserva. 409 `slot_taken`/`day_full` si ya no está; el navegador vuelve a pedir
 *    los huecos.
 */

const GET_LIMIT = { windowMs: 60_000, max: 60 };
const BOOK_LIMIT = { windowMs: 10 * 60_000, max: 8 };
const BOOK_PHONE_LIMIT = { windowMs: 60 * 60_000, max: 5 };

const notAvailable = () => apiError(404, "not_found", "Este enlace no está disponible.");
type Ctx = { params: Promise<{ orgSlug: string; eventSlug: string }> };

export async function GET(req: Request, { params }: Ctx): Promise<Response> {
  if (!agendaEnabled()) return agendaDisabledResponse();
  if (!checkRateLimit(`ev-get:${clientIp(req.headers)}`, GET_LIMIT).allowed) {
    return apiError(429, "rate_limited", "Demasiadas consultas. Espera un momento.");
  }
  const { orgSlug, eventSlug } = await params;
  const found = await resolvePublicEvent(orgSlug, eventSlug);
  if (!found.ok) {
    // La página distingue «en pausa» para ser amable; la API pública no filtra más que eso.
    return found.reason === "paused"
      ? apiError(404, "paused", "Este evento no está recibiendo reservas por ahora.")
      : notAvailable();
  }
  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if ((from && !isIsoDate(from)) || (to && !isIsoDate(to))) {
    return apiError(422, "invalid_range", "Las fechas deben ser AAAA-MM-DD.");
  }
  const withEx = withExtras(found.ctx, parsePicksParam(url.searchParams.get("extras")));
  if (!withEx.ok) return apiError(422, "invalid_extras", withEx.error);
  const ctx = withEx.ctx;
  const staffInfo = await eventStaffInfo(found.ctx);
  // «Seleccionar empleado»: el estado de cada persona para un día (y una hora, si ya se eligió).
  if (url.searchParams.get("staffStatus") === "1") {
    const day = url.searchParams.get("day");
    const slot = url.searchParams.get("slot");
    if (!day || !isIsoDate(day) || (slot && Number.isNaN(Date.parse(slot)))) {
      return apiError(422, "invalid_range", "Indica un día válido (AAAA-MM-DD).");
    }
    return Response.json(await eventStaffAvailability(ctx, day, slot ? new Date(slot).toISOString() : null));
  }
  const staffId = url.searchParams.get("staff");
  if (staffId && !staffInfo.choosable.some((p) => p.id === staffId)) {
    return apiError(422, "invalid_staff", "Ese profesional no está disponible para este servicio.");
  }
  const availability = await eventAvailability(ctx, { fromISO: from ?? undefined, toISO: to ?? undefined }, new Date(), { staffId: staffId || null });
  return Response.json({
    // El evento va SIN los extras aplicados (su duración base); el navegador suma lo elegido.
    event: found.ctx.event,
    organizationName: found.ctx.organizationName,
    staff: staffInfo,
    ...availability,
  });
}

export async function POST(req: Request, { params }: Ctx): Promise<Response> {
  if (!agendaEnabled()) return agendaDisabledResponse();
  if (!checkRateLimit(`ev-book:${clientIp(req.headers)}`, BOOK_LIMIT).allowed) {
    return apiError(429, "rate_limited", "Demasiados intentos. Espera unos minutos.");
  }
  const read = await readJsonLimited(req, PUBLIC_BODY_LIMIT);
  if (!read.ok) {
    return read.reason === "too_large"
      ? apiError(413, "too_large", "La petición es demasiado grande.")
      : apiError(422, "invalid_body", "El cuerpo debe ser JSON válido.");
  }
  const raw = read.data;
  const parsed = publicBookSchema.safeParse(raw);
  if (!parsed.success) {
    return apiError(422, "invalid_body", parsed.error.issues[0]?.message ?? "Datos inválidos.");
  }
  // Señuelo: una persona nunca llena este campo. Se responde «ok» sin crear nada, para no darle pistas al bot.
  if (parsed.data.visitor.website) return Response.json({ ok: true }, { status: 201 });

  const { orgSlug, eventSlug } = await params;
  const found = await resolvePublicEvent(orgSlug, eventSlug);
  if (!found.ok) return notAvailable();
  if (!checkRateLimit(`ev-book-phone:${found.ctx.organizationId}:${parsed.data.visitor.phone}`, BOOK_PHONE_LIMIT).allowed) {
    return apiError(429, "rate_limited", "Ya hiciste varias reservas con este número. Intenta más tarde.");
  }
  try {
    const withEx = withExtras(found.ctx, parsed.data.extras ?? {});
    if (!withEx.ok) return apiError(422, "invalid_extras", withEx.error);
    const booking = await bookPublicEvent(withEx.ctx, parsed.data.startUtc, parsed.data.visitor, new Date(), parsed.data.answers ?? {}, parsed.data.staffId ?? null, withEx.note);
    return Response.json({ booking }, { status: 201 });
  } catch (err) {
    // 422 con el detalle por pregunta; el navegador vuelve a pedir la definición por si cambió.
    if (err instanceof EventFormError) {
      return apiError(422, "form_invalid", "Revisa las respuestas del formulario.", { fields: err.errors });
    }
    if (err instanceof BookingError) return bookingErrorResponse(err);
    console.error("[reservas] error al reservar por enlace:", err instanceof Error ? err.message : "error");
    return apiError(500, "internal", "No pudimos completar la reserva. Inténtalo de nuevo.");
  }
}

