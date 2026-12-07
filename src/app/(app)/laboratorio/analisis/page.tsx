import { notFound } from "next/navigation";
import { AnalisisConversacionesClient } from "@/components/lab/analisis-conversaciones-client";
import { analysisEnabled } from "@/server/conversation-analysis/flag";

export const dynamic = "force-dynamic";

/** 049 — Apagada sin `ANALISIS_CONVERSACIONES`: la pantalla no existe en esta instancia (404). */
export default function AnalisisPage() {
  if (!analysisEnabled()) notFound();
  return <AnalisisConversacionesClient />;
}
