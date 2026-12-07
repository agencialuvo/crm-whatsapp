import { withAuth, parseBody } from "@/lib/api";
import { repurchaseSettingsSchema } from "@/lib/salon/repurchase-reminder";
import { automationErrorResponse } from "@/server/automation/http";
import { automationsEnabled } from "@/server/automation/flag";
import { salonGate } from "@/server/business/http";
import { getRepurchaseSettings, listReminderFlows, saveRepurchaseSettings } from "@/server/business/repurchase-reminders";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

async function gate(session: Parameters<typeof salonGate>[0]): Promise<Response | null> {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  return moduleGate(session.organizationId, "finances");
}

/** Panel → Ciclo de recompra → ajustes de los recordatorios (flujo, enfriamiento, automático). Dueño/admin. */
export const GET = withAuth(async (session) => {
  const blocked = await gate(session);
  if (blocked) return blocked;
  const { lastAutoRunOn, ...settings } = await getRepurchaseSettings(session.organizationId);
  const engine = automationsEnabled();
  return Response.json({ settings, lastAutoRunOn, engine, flows: engine ? await listReminderFlows(session.organizationId) : [] });
});

/** 422 cuerpo inválido o flujo que no es «Manual» · 404 el flujo no existe. */
export const PUT = withAuth(async (session, req: Request) => {
  const blocked = await gate(session);
  if (blocked) return blocked;
  const body = await parseBody(req, repurchaseSettingsSchema);
  if (!body.ok) return body.response;
  try {
    return Response.json({ settings: await saveRepurchaseSettings(session.organizationId, body.data) });
  } catch (err) {
    return automationErrorResponse(err);
  }
});
