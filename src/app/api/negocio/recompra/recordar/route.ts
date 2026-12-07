import { z } from "zod";
import { parseBody, withAuth } from "@/lib/api";
import { REMINDER_SKIP_TEXT, type ReminderSkip } from "@/lib/salon/repurchase-reminder";
import { automationErrorResponse } from "@/server/automation/http";
import { salonGate } from "@/server/business/http";
import { remindContact } from "@/server/business/repurchase-reminders";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ contactId: z.string().trim().min(1).max(64) }).strict();

const EXTRA_TEXT: Record<string, string> = {
  not_listed: "Este cliente ya no está en la lista (no le toca todavía, volvió o pasó a perdido).",
  no_phone: "No tiene un celular válido para abrir WhatsApp.",
  error: "No se pudo registrar el recordatorio. Inténtalo de nuevo.",
};

/**
 * Panel → Ciclo de recompra → «Recordar». Con un flujo elegido sale por el motor de Automatizaciones (baja, tope de
 * mensajes, ventana de 24 h, monedas); sin flujo abre WhatsApp con el mensaje, validado y REGISTRADO por el servidor.
 * La audiencia y las reglas se recalculan aquí: el cliente solo dice a quién. Solo dueño o administrador.
 * 200 `{ channel: "engine" | "wa_link" | "none" }` (con `none`, `reason` y `message`) · 409 el flujo elegido está apagado.
 */
export const POST = withAuth(async (session, req: Request) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "finances");
  if (planBlocked) return planBlocked;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  try {
    const r = await remindContact({ organizationId: session.organizationId, contactId: body.data.contactId, userId: session.userId });
    if (r.channel === "none") {
      const message = EXTRA_TEXT[r.reason] ?? REMINDER_SKIP_TEXT[r.reason as ReminderSkip] ?? "No se pudo recordar";
      return Response.json({ ...r, message });
    }
    return Response.json(r, { status: r.channel === "engine" ? 201 : 200 });
  } catch (err) {
    return automationErrorResponse(err);
  }
});
