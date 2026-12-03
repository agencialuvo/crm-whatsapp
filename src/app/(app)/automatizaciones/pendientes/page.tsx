import { PendingSendsClient } from "@/components/automatizaciones/pending-sends-client";
import { NegocioPage } from "@/components/negocio/negocio-page";
import { requireAutomationsPage } from "@/server/automation/page-guard";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ flujo?: string }> };

/** Automatizaciones — envíos pendientes: lo que no se entregó y «Enviar ahora». Solo dueño/administrador. */
export default async function PendientesPage({ searchParams }: Props) {
  await requireAutomationsPage();
  const { flujo } = await searchParams;
  return (
    <NegocioPage title="Envíos pendientes">
      <PendingSendsClient flowId={flujo?.trim() || null} />
    </NegocioPage>
  );
}
