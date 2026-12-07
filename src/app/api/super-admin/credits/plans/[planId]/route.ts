import { apiError, parseBody } from "@/lib/api";
import { auditIp, withSuperAdmin } from "@/lib/auth/super-admin";
import { planQuotaSchema } from "@/lib/super-admin-credits";
import { planQuotaUpdate } from "@/server/super-admin/credits";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ planId: string }> };

/**
 * Fija la cuota mensual de monedas de un plan (`{ coins }` o `{ unlimited: true }`). Rige desde el PRÓXIMO periodo de
 * cada organización: lo ya concedido en el periodo en curso no se reescribe. Queda en la auditoría del panel.
 */
export const PATCH = withSuperAdmin(async (admin, req, ctx: Params) => {
  const { planId } = await ctx.params;
  const body = await parseBody(req, planQuotaSchema);
  if (!body.ok) return body.response;
  const r = await planQuotaUpdate({ userId: admin.userId, email: admin.email, ip: auditIp(req) }, planId, body.data);
  if (!r.ok) return apiError(r.status, r.code, r.message);
  return Response.json({ plan: r.plan, changed: r.changed });
});
