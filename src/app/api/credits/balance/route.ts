import { withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { creditBadge } from "@/server/saas/credits-summary";

export const dynamic = "force-dynamic";

/**
 * El indicador de monedas de la cabecera: el saldo total de LA organización de la sesión (nunca de otra) y si quien
 * pregunta puede abrir «Ajustes → Monedas». Es una sola lectura de la caché de saldos: se pide en cada pantalla, así
 * que no arma el resumen completo (para eso está `/api/credits/summary`). Con las monedas apagadas responde
 * `{ enabled: false }` sin tocar la base. Cualquier miembro puede leerlo.
 */
export const GET = withAuth(async (session) => {
  const badge = await creditBadge(session.organizationId);
  return Response.json({ ...badge, canConfigure: canConfigure(session.role) });
});
