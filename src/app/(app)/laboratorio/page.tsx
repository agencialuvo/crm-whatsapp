import { LabClient } from "@/components/lab/lab-client";
import { analysisEnabled } from "@/server/conversation-analysis/flag";

export const dynamic = "force-dynamic";

export default function LabPage() {
  return <LabClient analisisActivo={analysisEnabled()} />;
}
