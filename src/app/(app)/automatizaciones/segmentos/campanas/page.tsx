import { NegocioPage } from "@/components/negocio/negocio-page";
import { CampaignsClient } from "@/components/segmentos/campaigns-client";
import { requireAutomationsPage } from "@/server/automation/page-guard";

export const dynamic = "force-dynamic";

/** Campañas a un segmento: estado, contadores y Lanzar / Pausar / Reanudar / Cancelar. Solo dueño/administrador. */
export default async function CampanasPage({ searchParams }: { searchParams: Promise<{ abrir?: string }> }) {
  await requireAutomationsPage();
  const { abrir } = await searchParams;
  return (
    <NegocioPage title="Campañas de segmento">
      <CampaignsClient abrirId={abrir ?? null} />
    </NegocioPage>
  );
}
