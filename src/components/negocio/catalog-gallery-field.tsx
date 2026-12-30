"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { Label } from "@/components/ui/label";
import { SortableGallery, type SortableGalleryItem } from "@/components/medios/sortable-gallery";
import { GalleryPickerDialog } from "@/components/medios/media-picker";
import type { MedioDto } from "@/lib/medios";
import { MAX_CATALOG_MEDIA } from "@/lib/salon/catalog-media";
import type { CatalogGalleryItemDto } from "@/lib/salon/types";
import { cn } from "@/lib/utils";

/** Un medio recién elegido en el selector → un elemento de la galería. */
export function galleryItemFromMedio(m: MedioDto): CatalogGalleryItemDto {
  return {
    mediaId: m.id,
    nombre: m.nombre,
    tipo: m.tipo,
    ruta: m.ruta,
    envio: m.envio,
    urlVariante: m.urlVariante,
    noEnviable: m.noEnviable,
    varianteEstado: m.varianteEstado,
    varianteError: m.varianteError,
  };
}

/** ¿Cambió la galería respecto a la guardada? (mismo contenido y mismo orden = no). */
export function galleryChanged(a: readonly CatalogGalleryItemDto[], b: readonly CatalogGalleryItemDto[]): boolean {
  return a.length !== b.length || a.some((x, i) => x.mediaId !== b[i]?.mediaId);
}

/**
 * 0106 — «Galería del agente» de un servicio u oferta: hasta 6 fotos o videos de la biblioteca que el agente podrá
 * enviar por WhatsApp. Aparte de la portada. Se reordena arrastrando (ratón, toque o teclado) o con ◀ ▶, y avisa del
 * estado de cada archivo para WhatsApp. Solo edita el estado del formulario: se guarda con «Guardar».
 */
export function CatalogGalleryField({
  id,
  value,
  onChange,
  initialIds,
  disabled,
  error,
}: {
  id: string;
  value: CatalogGalleryItemDto[];
  onChange: (value: CatalogGalleryItemDto[]) => void;
  /** Los que ya estaban guardados: uno que dejó de ser enviable se puede conservar (con aviso). */
  initialIds: readonly string[];
  disabled?: boolean;
  error?: string;
}) {
  const [picking, setPicking] = useState(false);
  const libres = MAX_CATALOG_MEDIA - value.length;

  /** Cada elemento de la galería del agente → una ficha del componente común (con su aviso de estado para WhatsApp). */
  const items: SortableGalleryItem[] = value.map((v) => ({
    id: v.mediaId,
    name: v.nombre,
    nombreReal: v.nombre,
    src: v.tipo === "video" ? (v.urlVariante ?? v.ruta) : v.ruta,
    video: v.tipo === "video",
    danger: v.noEnviable,
    badge: v.noEnviable
      ? { text: "No se envía", className: "bg-danger-tint text-danger-text" }
      : v.varianteEstado === "processing"
        ? { text: "Optimizando…", className: "bg-warning-tint text-warning-text" }
        : null,
  }));

  const avisos = value.flatMap((v): { tono: "error" | "info"; texto: string }[] => {
    if (v.noEnviable) {
      const motivo = v.varianteEstado === "failed" && v.varianteError ? ` Motivo: ${v.varianteError}` : "";
      return [
        {
          tono: "error" as const,
          texto: initialIds.includes(v.mediaId)
            ? `«${v.nombre}» ya no se puede enviar por WhatsApp. Quítalo o, en Medios, reintenta la optimización.${motivo}`
            : `«${v.nombre}» no se puede enviar por WhatsApp: quítalo para poder guardar.${motivo}`,
        },
      ];
    }
    if (v.varianteEstado === "processing") {
      return [
        {
          tono: "info" as const,
          texto: `«${v.nombre}» se está optimizando para WhatsApp. Puedes guardar: estará listo en unos minutos.`,
        },
      ];
    }
    return [];
  });

  return (
    <div className="space-y-1.5" role="group" aria-labelledby={`${id}-titulo`}>
      <div className="flex items-baseline justify-between gap-2">
        <Label id={`${id}-titulo`}>Galería del agente (opcional)</Label>
        <span className="text-xs tabular-nums text-text-3" aria-live="polite">
          {value.length} de {MAX_CATALOG_MEDIA}
        </span>
      </div>
      <p className="text-xs text-text-3">
        La portada se muestra en el catálogo. La galería son las fotos y videos que el agente podrá enviar por
        WhatsApp a quien pregunte por esto (hasta {MAX_CATALOG_MEDIA}, en este orden).
      </p>

      <SortableGallery
        id={id}
        addId={id}
        items={items}
        free={libres}
        disabled={disabled}
        error={!!error}
        onReorder={(orden) => {
          const porId = new Map(value.map((v) => [v.mediaId, v]));
          onChange(orden.map((mid) => porId.get(mid)!));
        }}
        onRemove={(mid) => onChange(value.filter((x) => x.mediaId !== mid))}
        onAdd={() => setPicking(true)}
        onRename={(mid, nombre) => onChange(value.map((v) => (v.mediaId === mid ? { ...v, nombre } : v)))}
      />
      {avisos.map((a, i) => (
        <p
          key={i}
          role={a.tono === "error" ? "alert" : "status"}
          className={cn(
            "rounded-md border px-2.5 py-1.5 text-xs",
            a.tono === "error"
              ? "border-danger-soft bg-danger-tint text-danger-text"
              : "border-warning-soft bg-warning-tint text-warning-text"
          )}
        >
          {a.texto}
        </p>
      ))}
      {error && (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      )}

      {picking &&
        createPortal(
          <GalleryPickerDialog
            excludeIds={value.map((v) => v.mediaId)}
            maxSelect={libres}
            onClose={() => setPicking(false)}
            onPick={(medios) => {
              const nuevos = medios
                .filter((m) => !value.some((v) => v.mediaId === m.id))
                .map(galleryItemFromMedio);
              onChange([...value, ...nuevos].slice(0, MAX_CATALOG_MEDIA));
              setPicking(false);
            }}
          />,
          document.body
        )}
    </div>
  );
}
