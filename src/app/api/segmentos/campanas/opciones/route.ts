import { withAuth } from "@/lib/api";
import { automationGate } from "@/server/automation/http";
import { flujosParaCampana } from "@/server/segments/campanas";

export const dynamic = "force-dynamic";

/** Los flujos manuales encendidos con que se puede enviar una campaña. Solo lectura. */
export const GET = withAuth(async (session) => {
  const denied = automationGate(session);
  if (denied) return denied;
  return Response.json({ flujos: await flujosParaCampana(session.organizationId) });
});
