import { NegocioPage } from "@/components/negocio/negocio-page";
import { SegmentsPreviewClient } from "@/components/segmentos/segments-preview-client";
import { requireAutomationsPage } from "@/server/automation/page-guard";

export const dynamic = "force-dynamic";

/** Segmentos (vista previa): a quién se le podría escribir según su historia con el negocio. Solo lectura; solo dueño/administrador. */
export default async function SegmentosPage() {
  await requireAutomationsPage();
  return (
    <NegocioPage title="Segmentos">
      <SegmentsPreviewClient />
    </NegocioPage>
  );
}
