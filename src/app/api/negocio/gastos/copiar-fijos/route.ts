import { parseBody, withAuth } from "@/lib/api";
import { copyFixedInputSchema } from "@/lib/salon/expenses";
import { copyFixedExpenses, previewFixedCarryOver } from "@/server/business/expenses";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

/**
 * «Copiar fijos del mes anterior». Solo dueño/administrador (es dinero).
 * GET: los gastos fijos del mes anterior, con la fecha que tendría cada copia y si ya hay uno con el mismo nombre.
 * POST `{ items: [{ sourceId, totalPriceCents }], confirmDuplicates? }`: crea las copias en el mes en curso.
 */
export const GET = withAuth(async (session) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "finances");
  if (planBlocked) return planBlocked;
  try {
    return Response.json(await previewFixedCarryOver(session.organizationId));
  } catch (err) {
    return salonErrorResponse(err);
  }
});

export const POST = withAuth(async (session, req: Request) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "finances");
  if (planBlocked) return planBlocked;
  const body = await parseBody(req, copyFixedInputSchema);
  if (!body.ok) return body.response;
  try {
    return Response.json(await copyFixedExpenses(session.organizationId, body.data), { status: 201 });
  } catch (err) {
    return salonErrorResponse(err);
  }
});
