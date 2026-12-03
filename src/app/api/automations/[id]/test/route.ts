import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { AutomationError, automationErrorResponse, automationGate } from "@/server/automation/http";
import { sendFlowTest } from "@/server/automation/test-send";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({ contactId: z.string().trim().min(1).max(64) }).strict();

/**
 * «Probar con un número»: manda el primer mensaje del flujo a ESE contacto, con datos de muestra. No arranca el flujo
 * ni deja historial. 404 flujo/contacto · 422 nada que enviar, baja, sin chat con texto libre.
 */
export const POST = withAuth(async (session, req: Request, ctx: Params) => {
  const denied = automationGate(session);
  if (denied) return denied;
  const { id } = await ctx.params;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  try {
    return Response.json(await sendFlowTest({ organizationId: session.organizationId, flowId: id, contactId: body.data.contactId }));
  } catch (err) {
    if (err instanceof AutomationError) return automationErrorResponse(err);
    // Un rechazo del envío (ventana cerrada, plantilla, número, Laboratorio) se muestra tal cual: es una prueba.
    console.warn(`[automatizaciones] la prueba del flujo ${id} no salió: ${err}`);
    return apiError(422, "test_failed", `No salió: ${err instanceof Error ? err.message : String(err)}`);
  }
});
