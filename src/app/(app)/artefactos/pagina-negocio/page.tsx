import { notFound, redirect } from "next/navigation";
import { BusinessPageScreen } from "@/components/artefactos/business-page-screen";
import { HeaderTools } from "@/components/header-tools";
import { canConfigure } from "@/lib/auth/roles";
import { getSessionOrNull } from "@/lib/auth/session";
import { agendaEnabled } from "@/server/agenda/flag";
import { requirePlanModule } from "@/server/business/page-guard";

export const dynamic = "force-dynamic";

/**
 * Página de negocio como pantalla propia dentro de Artefactos, con pestañas «Página» y «SEO» (`?tab=seo`).
 * Mismas puertas que `/artefactos`: sin la bandera `AGENDA` no existe, sin sesión va al inicio de sesión, el plan debe
 * incluir la agenda y solo administra el dueño o un administrador.
 */
export default async function PaginaNegocioPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  if (!agendaEnabled()) notFound();
  const session = await getSessionOrNull();
  if (!session) redirect("/iniciar-sesion");
  await requirePlanModule(session, "agenda");
  if (!canConfigure(session.role)) redirect("/citas");
  const { tab } = await searchParams;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between gap-3 border-b px-4 py-3 sm:px-6 sm:py-4">
        <h2 className="text-[17px] font-bold tracking-tight">Artefactos</h2>
        <HeaderTools />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <BusinessPageScreen initialTab={tab === "seo" ? "seo" : "page"} />
      </div>
    </div>
  );
}
