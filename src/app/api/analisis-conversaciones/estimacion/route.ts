import { withAuth } from "@/lib/api";
import { puertaAnalisis } from "@/server/conversation-analysis/guard";
import { estimarAnalisis } from "@/server/conversation-analysis/runner";

export const dynamic = "force-dynamic";

/** Cuántas conversaciones se leerían y cuánto cuesta aproximadamente, SIN llamar al modelo. */
export const GET = withAuth(async (session) => {
  const cerrada = puertaAnalisis(session);
  if (cerrada) return cerrada;
  return Response.json(await estimarAnalisis(session.organizationId));
});
