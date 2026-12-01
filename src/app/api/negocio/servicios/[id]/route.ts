import { parseBody, withAuth } from "@/lib/api";
import { servicePatchSchema } from "@/lib/salon/schemas";
import { deleteService, serviceRemovalImpact, updateService } from "@/server/business/catalog";
import { salonErrorResponse, salonGate } from "@/server/business/http";
import { moduleGate } from "@/server/business/saas-guard";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export const PATCH = withAuth(async (session, req: Request, ctx: Params) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "salon");
  if (planBlocked) return planBlocked;
  const { id } = await ctx.params;
  const body = await parseBody(req, servicePatchSchema);
  if (!body.ok) return body.response;
  try {
    const service = await updateService(session.organizationId, id, body.data);
    return Response.json({ service });
  } catch (err) {
    return salonErrorResponse(err);
  }
});

/**
 * 0104 — Qué pasará si se elimina, ANTES de confirmar: `action` `delete` (sin historial, se borra) o `archive`
 * (con ventas o citas, se archiva), y cuántas citas agendadas a futuro lo llevan.
 */
export const GET = withAuth(async (session, _req: Request, ctx: Params) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "salon");
  if (planBlocked) return planBlocked;
  const { id } = await ctx.params;
  try {
    return Response.json({ impact: await serviceRemovalImpact(session.organizationId, id) });
  } catch (err) {
    return salonErrorResponse(err);
  }
});

/** 0104 — Sin historial se borra (`deleted`); con ventas o citas se archiva (`archived`). Nunca 409. */
export const DELETE = withAuth(async (session, _req: Request, ctx: Params) => {
  const denied = salonGate(session, "manager");
  if (denied) return denied;
  const planBlocked = await moduleGate(session.organizationId, "salon");
  if (planBlocked) return planBlocked;
  const { id } = await ctx.params;
  try {
    const { action } = await deleteService(session.organizationId, id);
    return Response.json({ ok: true, action });
  } catch (err) {
    return salonErrorResponse(err);
  }
});
