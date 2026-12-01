import { withAuth } from "@/lib/api";
import { deleteRecurrence } from "@/server/business/expense-recurrence";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Eliminar la regla de un gasto fijo recurrente (vigente, en su último mes o terminada). Los gastos ya creados NO se
 * borran: se quedan como gastos fijos normales. Solo dueño/administrador.
 */
export const DELETE = withAuth(async (session, _req: Request, ctx: Params) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "finances");
  if (planBlocked) return planBlocked;
  const { id } = await ctx.params;
  try {
    return Response.json(await deleteRecurrence(session.organizationId, id));
  } catch (err) {
    return salonErrorResponse(err);
  }
});
