import { BrandingClient } from "@/components/settings/branding-client";
import { FaviconCard } from "@/components/settings/favicon-card";
import { LogoCard } from "@/components/settings/logo-card";
import { getBranding } from "@/server/branding";
import { getSessionOrNull } from "@/lib/auth/session";
import { businessTimezone } from "@/server/analytics/period";
import { DEFAULT_TIMEZONE } from "@/server/agenda/settings";
import { getSectorSetup, listBusinessSectors } from "@/server/business/sector-setup";
import { SECTOR_SETTINGS_VISIBLE } from "@/lib/nav";
import { canConfigure } from "@/lib/auth/roles";

export const dynamic = "force-dynamic";

export default async function BrandingSettingsPage() {
  // La marca se lee en el servidor para que la tarjeta del icono ya pinte la
  // vista previa correcta en el primer render, sin un parpadeo del generado al
  // subido mientras un fetch del cliente va y vuelve.
  const session = await getSessionOrNull();
  const branding = await getBranding(session?.organizationId);
  // La zona vigente (la elegida aquí, o la que ya tenía la agenda) para preseleccionarla.
  const timezone = session ? await businessTimezone(session.organizationId) : DEFAULT_TIMEZONE;

  // El rubro se muestra, no se edita aquí: solo si ya lo eligió; el enlace a su pantalla solo si esa pantalla existe.
  let sector: { name: string; href: string | null } | null = null;
  if (session) {
    const setup = await getSectorSetup(session.organizationId).catch(() => null);
    if (setup && setup.status === "chosen") {
      const name = (await listBusinessSectors().catch(() => [])).find((s) => s.key === setup.categoryKey)?.name;
      if (name) sector = { name, href: SECTOR_SETTINGS_VISIBLE && canConfigure(session.role) ? "/ajustes/sector" : null };
    }
  }

  return (
    <div className="w-full max-w-5xl space-y-6">
      {/* El logo viaja como prop: al subirlo o quitarlo, FaviconCard refresca
          la página y la vista previa de la marca lo sigue sin recargar. */}
      <BrandingClient
        key={timezone}
        favicon={branding.favicon}
        logo={branding.logo ?? null}
        initialTimezone={timezone}
        sector={sector}
        logoSlot={
          <>
            <LogoCard branding={branding} />
            <FaviconCard branding={branding} />
          </>
        }
      />
    </div>
  );
}
