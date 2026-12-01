import { z } from "zod";
import { parseBody, withAuth } from "@/lib/api";
import { repeatInputSchema } from "@/lib/salon/recurrence";
import { makeExpenseRecurring } from "@/server/business/expense-recurrence";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({ repeat: repeatInputSchema });

/**
 * «Hacer recurrente»: un gasto FIJO que ya existe pasa a repetirse cada mes (hasta un mes límite o hasta detenerlo).
 * Cuerpo: `{ repeat: { mode, untilMonth?, confirmPastStart? } }`. Solo dueño/administrador.
 */
export const POST = withAuth(async (session, req: Request, ctx: Params) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "finances");
  if (planBlocked) return planBlocked;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const { id } = await ctx.params;
  try {
    return Response.json(await makeExpenseRecurring(session.organizationId, id, body.data.repeat), { status: 201 });
  } catch (err) {
    return salonErrorResponse(err);
  }
});
