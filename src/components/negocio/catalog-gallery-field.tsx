"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { ChevronLeft, ChevronRight, Film, GripVertical, Plus, X } from "lucide-react";
import { Label } from "@/components/ui/label";
import { GalleryPickerDialog } from "@/components/medios/media-picker";
import type { MedioDto } from "@/lib/medios";
import { MAX_CATALOG_MEDIA, moveCatalogMedia, entriesFromIds } from "@/lib/salon/catalog-media";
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
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const libres = MAX_CATALOG_MEDIA - value.length;

  function mover(mediaId: string, to: number) {
    const orden = moveCatalogMedia(
      entriesFromIds(value.map((v) => v.mediaId)),
      mediaId,
      to
    ).map((e) => e.mediaId);
    const porId = new Map(value.map((v) => [v.mediaId, v]));
    onChange(orden.map((mid) => porId.get(mid)!));
  }

  function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = value.findIndex((v) => v.mediaId === active.id);
    const to = value.findIndex((v) => v.mediaId === over.id);
    if (from < 0 || to < 0) return;
    onChange(arrayMove(value, from, to));
  }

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

      <DndContext id={`${id}-dnd`} sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={value.map((v) => v.mediaId)} strategy={rectSortingStrategy}>
          <ul className="grid grid-cols-3 gap-2">
            {value.map((v, i) => (
              <GalleryTile
                key={v.mediaId}
                item={v}
                index={i}
                total={value.length}
                disabled={disabled}
                onLeft={() => mover(v.mediaId, i - 1)}
                onRight={() => mover(v.mediaId, i + 1)}
                onRemove={() => onChange(value.filter((x) => x.mediaId !== v.mediaId))}
              />
            ))}
            {libres > 0 && (
              <li>
                <button
                  id={id}
                  type="button"
                  onClick={() => setPicking(true)}
                  disabled={disabled}
                  className={cn(
                    "flex aspect-square w-full flex-col items-center justify-center gap-1 rounded-md border border-dashed text-xs text-text-2 transition-colors",
                    "hover:border-brand hover:bg-brand-tint hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                    error && "border-danger"
                  )}
                >
                  <Plus className="h-5 w-5" aria-hidden />
                  <span className="font-semibold">Agregar</span>
                  <span className="text-text-3">
                    {libres} {libres === 1 ? "lugar libre" : "lugares libres"}
                  </span>
                </button>
              </li>
            )}
          </ul>
        </SortableContext>
      </DndContext>

      {value.length > 1 && (
        <p className="text-xs text-text-3">Arrastra desde el asa o usa ◀ ▶ para cambiar el orden.</p>
      )}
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

function GalleryTile({
  item,
  index,
  total,
  disabled,
  onLeft,
  onRight,
  onRemove,
}: {
  item: CatalogGalleryItemDto;
  index: number;
  total: number;
  disabled?: boolean;
  onLeft: () => void;
  onRight: () => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: item.mediaId,
    disabled,
  });
  const esVideo = item.tipo === "video";
  const insignia = item.noEnviable
    ? { texto: "No se envía", clase: "bg-danger-tint text-danger-text" }
    : item.varianteEstado === "processing"
      ? { texto: "Optimizando…", clase: "bg-warning-tint text-warning-text" }
      : null;
  const boton =
    "flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40";

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: transform ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)` : undefined,
        transition,
      }}
      className={cn(
        "relative aspect-square overflow-hidden rounded-md border bg-muted",
        isDragging && "z-10 opacity-80 shadow-pop",
        item.noEnviable && "border-danger"
      )}
      title={item.nombre}
    >
      {esVideo ? (
        <video
          src={item.urlVariante ?? item.ruta}
          muted
          playsInline
          preload="metadata"
          className="h-full w-full object-cover"
          aria-label={item.nombre}
        />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.ruta} alt={item.nombre} loading="lazy" className="h-full w-full object-cover" />
      )}

      <span className="absolute left-1.5 top-1.5 flex h-5 min-w-5 items-center justify-center gap-0.5 rounded-full bg-black/65 px-1.5 text-[11px] font-semibold text-white">
        {index + 1}
        {esVideo && <Film className="h-3 w-3" aria-label="Video" />}
      </span>
      <button
        type="button"
        ref={setActivatorNodeRef}
        aria-label={`Mover ${item.nombre} (posición ${index + 1} de ${total})`}
        disabled={disabled}
        className={cn(boton, "absolute right-1.5 top-1.5 cursor-grab touch-none active:cursor-grabbing")}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-3.5 w-3.5" aria-hidden />
      </button>

      {insignia && (
        <span className={cn("absolute inset-x-1 bottom-8 truncate rounded px-1 py-0.5 text-[10px] font-medium", insignia.clase)}>
          {insignia.texto}
        </span>
      )}

      <div className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-between">
        <div className="flex gap-1">
          <button
            type="button"
            className={boton}
            onClick={onLeft}
            disabled={disabled || index === 0}
            aria-label={`Mover ${item.nombre} antes`}
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button
            type="button"
            className={boton}
            onClick={onRight}
            disabled={disabled || index === total - 1}
            aria-label={`Mover ${item.nombre} después`}
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
        <button
          type="button"
          className={cn(boton, "hover:bg-danger")}
          onClick={onRemove}
          disabled={disabled}
          aria-label={`Quitar ${item.nombre} de la galería`}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
    </li>
  );
}
