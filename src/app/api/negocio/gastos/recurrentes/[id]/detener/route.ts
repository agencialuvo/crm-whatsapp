import { withAuth } from "@/lib/api";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { stopRecurrence } from "@/server/business/expense-recurrence";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Detener la repetición: el fin pasa a ser el mes en curso. No borra ni cambia ningún gasto ya creado (una repetición
 * que aún no empezó se elimina). Solo dueño/administrador.
 */
export const POST = withAuth(async (session, _req: Request, ctx: Params) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "finances");
  if (planBlocked) return planBlocked;
  const { id } = await ctx.params;
  try {
    return Response.json(await stopRecurrence(session.organizationId, id));
  } catch (err) {
    return salonErrorResponse(err);
  }
});
