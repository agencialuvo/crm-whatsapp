import { withAuth } from "@/lib/api";
import { listRecurrences } from "@/server/business/expense-recurrence";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

/** Los gastos fijos recurrentes del negocio (vigentes primero). Solo dueño/administrador. */
export const GET = withAuth(async (session) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "finances");
  if (planBlocked) return planBlocked;
  try {
    return Response.json({ recurrences: await listRecurrences(session.organizationId) });
  } catch (err) {
    return salonErrorResponse(err);
  }
});
