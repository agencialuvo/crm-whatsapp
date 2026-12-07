import { apiError, parseBody } from "@/lib/api";
import { auditIp, withSuperAdmin } from "@/lib/auth/super-admin";
import { rateSetSchema } from "@/lib/super-admin-credits";
import { rateSet, ratesOverview } from "@/server/super-admin/credits";

export const dynamic = "force-dynamic";

/** El historial de tarifas de monedas: la vigente de cada clave, las programadas y las anteriores. Solo Super Admin. */
export const GET = withSuperAdmin(async () => Response.json({ rates: await ratesOverview() }));

/**
 * Agrega una versión de una tarifa (nunca edita una existente: el historial queda). Monedas con hasta 2 decimales
 * (0 = solo medido), motivo obligatorio, inicio opcional (no pasado). Queda en la auditoría del panel.
 */
export const POST = withSuperAdmin(async (admin, req) => {
  const body = await parseBody(req, rateSetSchema);
  if (!body.ok) return body.response;
  const r = await rateSet({ userId: admin.userId, email: admin.email, ip: auditIp(req) }, body.data);
  if (!r.ok) return apiError(r.status, r.code, r.message);
  return Response.json({ rate: r.rate }, { status: 201 });
});
