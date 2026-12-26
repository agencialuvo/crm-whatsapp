"use client";

import type { Branding } from "@/lib/branding";
import { FAVICON_MIMES, MAX_FAVICON_BYTES } from "@/lib/favicon";
import { DEFAULT_FAVICON_SRC } from "@/lib/favicon-default";
import { BrandAssetCard } from "@/components/settings/brand-asset-card";

/**
 * El ícono de la pestaña. Se ve en una simulación de pestaña: con favicon propio, el suyo; sin él, el de LIA
 * (el predeterminado, el mismo que lleva la pestaña).
 */
export function FaviconCard({ branding }: { branding: Branding }) {
  return (
    <BrandAssetCard
      noun="favicon"
      title="Favicon (ícono de la pestaña)"
      description="El ícono cuadrado que aparece en la pestaña del navegador. El logo del negocio es otro archivo."
      endpoint="/api/settings/branding/favicon"
      field="favicon"
      initial={branding.favicon}
      hrefOf={(f) => `/api/branding/favicon?v=u${f.version}`}
      accept={FAVICON_MIMES.join(",")}
      maxBytes={MAX_FAVICON_BYTES}
      maxPx={128}
      square
      limitsText={`ICO, PNG, SVG o WebP, cuadrado 1:1, hasta ${Math.round(MAX_FAVICON_BYTES / 1024)} KB.`}
      emptyNote="La pestaña usa el ícono de LIA (predeterminado)."
      ownNote="Reemplaza al de LIA en la pestaña del navegador."
      preview={(src) => (
        // Simulación de pestaña. Sin next/image a propósito: es un archivo de una ruta propia, de 16 px.
        <div className="flex h-9 w-44 shrink-0 items-center gap-2 rounded-t-lg border border-b-0 bg-card px-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src ?? DEFAULT_FAVICON_SRC} alt="Vista previa del favicon" width={16} height={16} className="h-4 w-4 object-contain" />
          <span className="truncate text-xs text-text-2">{branding.name}</span>
        </div>
      )}
    />
  );
}
