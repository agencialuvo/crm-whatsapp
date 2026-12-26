import { apiError } from "@/lib/api";
import { agendaEnabled } from "@/server/agenda/flag";
import { getPublicBusinessPage } from "@/server/business-page/page";

export const dynamic = "force-dynamic";

/** Página de negocio — lectura PÚBLICA (sin sesión). Solo datos pensados para el público; pausada o inexistente = 404 igual. */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  if (!agendaEnabled()) return apiError(404, "not_found", "No disponible.");
  const { slug } = await params;
  const found = await getPublicBusinessPage(slug);
  if (!found.ok) return apiError(404, "not_found", "No disponible.");
  return Response.json({ page: found.page }, { headers: { "Cache-Control": "no-store" } });
}
