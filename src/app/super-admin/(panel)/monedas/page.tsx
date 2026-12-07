import { CreditPacksPanel } from "@/components/super-admin/credit-packs-panel";
import { CreditPricingPanel } from "@/components/super-admin/credit-pricing-panel";
import { CreditsPanel } from "@/components/super-admin/credits-panel";

export const dynamic = "force-dynamic";

/** Monedas (Super Admin): calibración del modo sombra y operación por organización. El gate vive en el layout del panel. */
export default function SuperAdminCreditsPage() {
  return (
    <div className="space-y-10">
      <CreditsPanel />
      <CreditPricingPanel />
      <CreditPacksPanel />
    </div>
  );
}
