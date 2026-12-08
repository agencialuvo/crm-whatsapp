import { z } from "zod";
import { withAuth } from "@/lib/api";
import { timeInTz } from "@/lib/time/slots";
import { agendaDisabledResponse, agendaEnabled } from "@/server/agenda/flag";
import { computeBookableSlots } from "@/server/agenda/availability";
import { getSettings } from "@/server/agenda/settings";
import { salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

const query = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  serviceId: z.string().min(1).optional(),
  comboId: z.string().min(1).optional(),
});

/**
 * Módulo SALON — las horas en que cabe un servicio u oferta un día concreto, calculadas por el MISMO motor que usa el
 * agente (`bookableSlots`: cuadrícula + empalme tras cada cita, duración real, respiro, cupos y turnos). Es lo que
 * ofrece «Agendar cita» del tablero, así quien agenda a mano y el agente ven los mismos huecos.
 */
export const GET = withAuth(async (session, req: Request) => {
  const denied = salonGate(session, "member");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "agenda");
  if (planBlocked) return planBlocked;
  if (!agendaEnabled()) return agendaDisabledResponse();

  const url = new URL(req.url);
  const parsed = query.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success || !parsed.data.serviceId === !parsed.data.comboId) {
    return Response.json({ error: "invalid_query" }, { status: 422 });
  }
  const { date, serviceId, comboId } = parsed.data;
  const settings = await getSettings(session.organizationId);
  const slots = await computeBookableSlots(session.organizationId, {
    fromISO: date,
    toISO: date,
    serviceId: serviceId ?? null,
    comboId: comboId ?? null,
    settings,
  });
  return Response.json({
    starts: slots.map((s) => ({
      startUtc: s.startUtc,
      time: timeInTz(s.startUtc, settings.timezone),
      free: Math.max(1, s.staffIds.length),
    })),
  });
});
