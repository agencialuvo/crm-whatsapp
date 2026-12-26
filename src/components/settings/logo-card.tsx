"use client";

import { ImageOff } from "lucide-react";
import { type Branding } from "@/lib/branding";
import { logoHref, MAX_LOGO_BYTES } from "@/lib/favicon";
import { BrandAssetCard } from "@/components/settings/brand-asset-card";

/**
 * El LOGO del negocio: barra lateral del CRM, inicio de sesión y página pública. Es un archivo distinto del favicon.
 * Aquí solo se ve el logo PROPIO; sin él se muestra un recuadro neutro (el respaldo de la barra lateral se explica en texto).
 */
export function LogoCard({ branding }: { branding: Branding }) {
  const fallback = branding.favicon
    ? "Mientras tanto, la barra lateral usa el favicon como respaldo."
    : "Mientras tanto, la barra lateral usa el ícono de LIA.";
  return (
    <BrandAssetCard
      noun="logo"
      title="Logo del negocio"
      description="Se ve en la barra lateral del CRM, en el inicio de sesión y en tu página pública."
      endpoint="/api/settings/branding/logo"
      field="logo"
      initial={branding.logo ?? null}
      hrefOf={logoHref}
      accept="image/png,image/svg+xml,image/jpeg,image/webp"
      maxBytes={MAX_LOGO_BYTES}
      maxPx={512}
      limitsText={`PNG, SVG, JPEG o WebP, hasta ${Math.round(MAX_LOGO_BYTES / 1024)} KB. Mejor con fondo transparente.`}
      emptyNote={fallback}
      ownNote="Reemplaza al respaldo en la barra lateral, el inicio de sesión y tu página pública."
      preview={(src) =>
        src ? (
          // Archivo de una ruta propia, ya pequeño: sin el optimizador de next/image.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="Logo del negocio" className="h-16 w-16 shrink-0 rounded-lg border bg-card object-contain p-1" />
        ) : (
          <div
            className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-dashed bg-card text-text-3"
            aria-label="Sin logo propio"
          >
            <ImageOff className="h-5 w-5" />
          </div>
        )
      }
    />
  );
}
