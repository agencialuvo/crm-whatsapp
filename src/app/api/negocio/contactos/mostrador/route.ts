import { z } from "zod";
import { parseBody, withAuth } from "@/lib/api";
import { createWalkInContact } from "@/server/business/clients";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

/** El nombre es opcional (vacío = «Cliente mostrador»); no se pide celular. */
const bodySchema = z.object({
  name: z.string().trim().max(80, "Admite hasta 80 caracteres").nullish(),
});

/**
 * «Cliente mostrador»: agendar a quien llega sin dar datos, sin nombre ni celular obligatorios. Crea un contacto
 * propio por cita (editable después en Contactos). Todo el equipo agenda, así que basta ser del equipo.
 */
export const POST = withAuth(async (session, req: Request) => {
  const denied = salonGate(session, "member");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, ["salon", "finances", "agenda"]);
  if (planBlocked) return planBlocked;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  try {
    const contact = await createWalkInContact(session.organizationId, { name: body.data.name });
    return Response.json({ contact }, { status: 201 });
  } catch (err) {
    return salonErrorResponse(err);
  }
});
