import { PUBLIC_BODY_LIMIT, readJsonLimited } from "@/lib/read-json";
import { apiError } from "@/lib/api";
import { rescheduleBodySchema } from "@/lib/booking-manage";
import { checkRateLimit, clientIp } from "@/lib/rate-limit";
import { isIsoDate } from "@/lib/time/calendar";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { cancelByClient, ManageError, rescheduleByClient, rescheduleOptions, resolveManagedBooking, viewOf } from "@/server/agenda/booking-manage";
import { BookingError } from "@/server/agenda/service";
import { bookingErrorResponse } from "@/server/agenda/http";

export const dynamic = "force-dynamic";

/**
 * Enlaces de reserva (Paso 3) — la API PÚBLICA de autogestión de UNA cita. La puerta es el enlace opaco firmado: un enlace
 * que no existe, está mal firmado o es de otra cosa responde siempre lo mismo (404), sin pistas. Sin la bandera `AGENDA`, 404.
 *
 *  - GET   `?from=&to=`: la cita, lo que puede hacer y —si puede moverla— los huecos reales para reprogramar.
 *  - POST  `{ action: "cancel" }`: cancela. 409 `not_allowed` si el evento no lo permite o ya pasó el plazo.
 *  - POST  `{ action: "reschedule", startUtc }`: la mueve. 409 `slot_taken`/`day_full` si el hueco ya no está.
 */

const READ_LIMIT = { windowMs: 60_000, max: 60 };
const WRITE_LIMIT = { windowMs: 10 * 60_000, max: 12 };

const notFound = () => apiError(404, "not_found", "Este enlace no está disponible.");
type Ctx = { params: Promise<{ token: string }> };

export async function GET(req: Request, { params }: Ctx): Promise<Response> {
  if (!agendaEnabled()) return agendaDisabledResponse();
  if (!checkRateLimit(`bk-manage-get:${clientIp(req.headers)}`, READ_LIMIT).allowed) {
    return apiError(429, "rate_limited", "Demasiadas consultas. Espera un momento.");
  }
  const { token } = await params;
  const ctx = await resolveManagedBooking(token);
  if (!ctx) return notFound();
  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if ((from && !isIsoDate(from)) || (to && !isIsoDate(to))) {
    return apiError(422, "invalid_range", "Las fechas deben ser AAAA-MM-DD.");
  }
  const booking = await viewOf(ctx);
  // Los huecos solo se calculan cuando se pidieron Y puede moverla (si no, no hay nada que mostrar).
  const wantsDays = url.searchParams.get("days") === "1";
  if (!wantsDays || !booking.canReschedule) return Response.json({ booking });
  const availability = await rescheduleOptions(ctx, { fromISO: from ?? undefined, toISO: to ?? undefined });
  return Response.json({ booking, ...availability });
}

export async function POST(req: Request, { params }: Ctx): Promise<Response> {
  if (!agendaEnabled()) return agendaDisabledResponse();
  if (!checkRateLimit(`bk-manage-post:${clientIp(req.headers)}`, WRITE_LIMIT).allowed) {
    return apiError(429, "rate_limited", "Demasiados intentos. Espera unos minutos.");
  }
  const read = await readJsonLimited(req, PUBLIC_BODY_LIMIT);
  if (!read.ok) {
    return read.reason === "too_large"
      ? apiError(413, "too_large", "La petición es demasiado grande.")
      : apiError(422, "invalid_body", "El cuerpo debe ser JSON válido.");
  }
  const raw = read.data;
  const action = (raw as { action?: unknown } | null)?.action;
  const { token } = await params;
  const ctx = await resolveManagedBooking(token);
  if (!ctx) return notFound();
  try {
    if (action === "cancel") {
      return Response.json({ booking: await cancelByClient(ctx) });
    }
    if (action === "reschedule") {
      const { action: _a, ...rest } = raw as Record<string, unknown>;
      const parsed = rescheduleBodySchema.safeParse(rest);
      if (!parsed.success) return apiError(422, "invalid_body", "Elige un horario válido.");
      return Response.json({ booking: await rescheduleByClient(ctx, parsed.data.startUtc) });
    }
    return apiError(422, "invalid_body", "Acción no válida.");
  } catch (err) {
    if (err instanceof ManageError) return apiError(409, err.code, err.message);
    if (err instanceof BookingError) return bookingErrorResponse(err);
    console.error("[reservas] error al gestionar la cita:", err instanceof Error ? err.message : "error");
    return apiError(500, "internal", "No pudimos completar el cambio. Inténtalo de nuevo.");
  }
}
