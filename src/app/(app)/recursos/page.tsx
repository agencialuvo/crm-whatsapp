import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ArtifactsClient } from "@/components/recursos/artifacts-client";
import { HeaderTools } from "@/components/header-tools";
import { getAuth } from "@/lib/auth";
import { canConfigure } from "@/lib/auth/roles";
import { getSessionOrNull } from "@/lib/auth/session";
import { ensureOrganizationSlug } from "@/server/agenda/event-types";
import { agendaEnabled } from "@/server/agenda/flag";
import { getBranding } from "@/server/branding";
import { requirePlanModule } from "@/server/business/page-guard";

export const dynamic = "force-dynamic";

type Params = { evento?: string; nuevo?: string; pagina?: string };

/**
 * Recursos (Paso A) — un solo lugar para crear, editar y ver lo que el negocio comparte con sus clientes. Hoy: eventos con
 * calendario (los enlaces de reserva de los Pasos 1–4), con el listado y la edición en la MISMA página. La selección vive en la
 * URL (`?evento=<id>` o `?nuevo=evento`), así que «Citas» puede llevar directo a crear uno.
 *
 * Mismas puertas que `/citas/enlaces`: sin la bandera `AGENDA` no existe, sin sesión va al inicio de sesión, el plan debe
 * incluir la agenda y solo administra el dueño o un administrador.
 */
export default async function RecursosPage({ searchParams }: { searchParams: Promise<Params> }) {
  if (!agendaEnabled()) notFound();
  const session = await getSessionOrNull();
  if (!session) redirect("/iniciar-sesion");
  await requirePlanModule(session, "agenda");
  if (!canConfigure(session.role)) redirect("/citas");

  const params = await searchParams;
  // Enlaces anteriores (`?pagina=1`, `?nuevo=pagina`): la Página de negocio ahora tiene su propia pantalla.
  if (params.pagina === "1" || params.nuevo === "pagina") redirect("/recursos/pagina-negocio");
  const [orgSlug, branding, authSession] = await Promise.all([
    ensureOrganizationSlug(session.organizationId),
    getBranding(session.organizationId),
    getAuth().api.getSession({ headers: await headers() }),
  ]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between gap-3 border-b px-4 py-3 sm:px-6 sm:py-4">
        <h2 className="text-[17px] font-bold tracking-tight">Recursos</h2>
        <HeaderTools />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <ArtifactsClient
          orgSlug={orgSlug}
          currency={branding.currency}
          hostName={authSession?.user.name?.trim() || "Tú"}
          initialEventId={params.evento?.trim() ? params.evento.trim().slice(0, 64) : null}
          startNew={params.nuevo === "evento"}
        />
      </div>
    </div>
  );
}
