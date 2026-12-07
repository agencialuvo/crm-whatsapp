import { AiClient } from "@/components/settings/ai-client";
import { creditsEnabled } from "@/server/saas/credits-summary";

export const dynamic = "force-dynamic";

export default function AiSettingsPage() {
  return <AiClient monedas={creditsEnabled()} />;
}
