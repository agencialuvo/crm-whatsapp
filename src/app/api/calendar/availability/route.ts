import { apiError, withAuth } from "@/lib/api";
import { dayIsoInTz, timeInTz, dayLabelInTz } from "@/lib/time/slots";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { computeAvailability, computeRescheduleSlots } from "@/server/agenda/availability";
import { getSettings } from "@/server/agenda/settings";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 015 — Los huecos libres, para el operador.
 *
 * A diferencia de la superficie del bot, esta NO registra oferta: es la vista
 * de quien ya está mirando la agenda y elige de lo que ve.
 *
 * Sin huecos responde `{"slots":[]}` con 200: agenda llena es una respuesta,
 * no un error.
 */
export const GET = withAuth(async (session, req: Request) => {
  if (!agendaEnabled()) return agendaDisabledResponse();
  const planBlocked = await moduleGate(session.organizationId, "agenda");
  if (planBlocked) return planBlocked;

  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  const settings = await getSettings(session.organizationId);
  const now = new Date();
  const range = {
    fromISO: from && ISO_DATE.test(from) ? from : undefined,
    toISO: to && ISO_DATE.test(to) ? to : undefined,
    settings,
    now,
  };
  // Con `bookingId`: las horas para mover ESA cita (su duración real y sin que ella misma ocupe).
  const bookingId = url.searchParams.get("bookingId");
  // `anyTime=1` (con un solo día): cualquier hora cada 5 min en que quepa, no solo las que se ofrecen al cliente.
  const anyTime = url.searchParams.get("anyTime") === "1" && !!range.fromISO && range.fromISO === range.toISO;
  const slots = bookingId
    ? await computeRescheduleSlots(session.organizationId, bookingId, { ...range, anyTime })
    : await computeAvailability(session.organizationId, range);
  if (!slots) return apiError(404, "not_found", "Cita no encontrada");

  return Response.json({
    slots: slots.map((s) => ({
      ...s,
      dayIso: dayIsoInTz(new Date(s.startUtc), settings.timezone),
      dayLabel: dayLabelInTz(s.startUtc, settings.timezone, now),
      time: timeInTz(s.startUtc, settings.timezone),
    })),
  });
});
