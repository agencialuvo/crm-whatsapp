"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Eye, Film, GripVertical, Pencil, Plus, X } from "lucide-react";
import { MediaViewDialog, RenombrarMedioDialog } from "@/components/medios/media-field";
import { cn } from "@/lib/utils";

/**
 * LA galería del sistema (el diseño de «Servicios»): fotos cuadradas numeradas, asa para arrastrar, ◀ ▶ para mover,
 * ✕ para quitar y un recuadro «Agregar». Todo módulo con galería (servicios, ofertas, Página de negocio…) usa este
 * componente para verse y comportarse igual. Es presentacional: quien lo usa guarda el estado y el selector de Medios.
 */

export type SortableGalleryItem = {
  id: string;
  name: string;
  /** Imagen, o el video (se pinta como `<video>`). */
  src: string;
  video?: boolean;
  /** Nombre real en la biblioteca, si `name` es solo una etiqueta («Imagen 1»). Sin él se lee de la biblioteca. */
  nombreReal?: string;
  /** Borde rojo (p. ej. un archivo que ya no se puede usar). */
  danger?: boolean;
  /** Etiqueta sobre la parte baja de la foto (estado, «Principal»…). */
  badge?: { text: string; className: string } | null;
};

/** Clase de los botones redondos sobre la foto; la comparten los botones extra de cada módulo. */
export const galleryButtonClass =
  "flex h-6 w-6 items-center justify-center rounded-full bg-black/65 text-white hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40";

export function SortableGallery({
  id,
  items,
  onReorder,
  onRemove,
  onAdd,
  onRename,
  free,
  disabled,
  error,
  columnsClass = "grid-cols-3",
  extras,
  addId,
}: {
  /** Prefijo único (también para `DndContext`). */
  id: string;
  items: SortableGalleryItem[];
  /** El nuevo orden completo de ids. */
  onReorder: (ids: string[]) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
  /** Con esto, cada foto tiene «Renombrar» (el `id` es el del archivo en la biblioteca); recibe el nombre nuevo. */
  onRename?: (id: string, nombre: string) => void;
  /** Cuántos lugares libres quedan (0 = sin recuadro «Agregar»). */
  free: number;
  disabled?: boolean;
  error?: boolean;
  columnsClass?: string;
  /** Botones propios de cada módulo (junto a ◀ ▶ ✕). */
  extras?: (item: SortableGalleryItem, index: number) => React.ReactNode;
  /** `id` del botón «Agregar» (para enlazar la etiqueta del campo). */
  addId?: string;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );
  const ids = items.map((i) => i.id);
  // «Ver»: el mismo visor que el campo de un archivo y que Medios.
  const [viendo, setViendo] = useState<SortableGalleryItem | null>(null);
  const [renombrando, setRenombrando] = useState<SortableGalleryItem | null>(null);

  function move(from: number, to: number) {
    if (to < 0 || to >= ids.length) return;
    onReorder(arrayMove(ids, from, to));
  }

  function onDragEnd(e: DragEndEvent) {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    move(from, to);
  }

  return (
    <>
      <DndContext id={`${id}-dnd`} sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={ids} strategy={rectSortingStrategy}>
          <ul className={cn("grid gap-2", columnsClass)}>
            {items.map((item, i) => (
              <GalleryTile
                key={item.id}
                item={item}
                index={i}
                total={items.length}
                disabled={disabled}
                onLeft={() => move(i, i - 1)}
                onRight={() => move(i, i + 1)}
                onRemove={() => onRemove(item.id)}
                onView={() => setViendo(item)}
                onRename={onRename ? () => setRenombrando(item) : undefined}
                extras={extras?.(item, i)}
              />
            ))}
            {free > 0 && (
              <li>
                <button
                  id={addId}
                  type="button"
                  onClick={onAdd}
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
                    {free} {free === 1 ? "lugar libre" : "lugares libres"}
                  </span>
                </button>
              </li>
            )}
          </ul>
        </SortableContext>
      </DndContext>
      {items.length > 1 && <p className="text-xs text-text-3">Arrastra desde el asa o usa ◀ ▶ para cambiar el orden.</p>}
      {viendo &&
        createPortal(
          <MediaViewDialog nombre={viendo.name} tipo={viendo.video ? "video" : "image"} src={viendo.src} onClose={() => setViendo(null)} />,
          document.body
        )}
      {renombrando &&
        onRename &&
        createPortal(
          <RenombrarMedioDialog
            id={renombrando.id}
            nombre={renombrando.nombreReal}
            onClose={() => setRenombrando(null)}
            onRenamed={(n) => {
              onRename(renombrando.id, n);
              setRenombrando(null);
            }}
          />,
          document.body
        )}
    </>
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
  onView,
  onRename,
  extras,
}: {
  item: SortableGalleryItem;
  index: number;
  total: number;
  disabled?: boolean;
  onLeft: () => void;
  onRight: () => void;
  onRemove: () => void;
  onView: () => void;
  onRename?: () => void;
  extras?: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id, disabled });

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: transform ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)` : undefined,
        transition,
      }}
      className={cn("relative aspect-square overflow-hidden rounded-md border bg-muted", isDragging && "z-10 opacity-80 shadow-pop", item.danger && "border-danger")}
      title={item.name}
    >
      {item.video ? (
        <video src={item.src} muted playsInline preload="metadata" className="h-full w-full object-cover" aria-label={item.name} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.src} alt={item.name} loading="lazy" className="h-full w-full object-cover" />
      )}

      <span className="absolute left-1.5 top-1.5 flex h-5 min-w-5 items-center justify-center gap-0.5 rounded-full bg-black/65 px-1.5 text-[11px] font-semibold text-white">
        {index + 1}
        {item.video && <Film className="h-3 w-3" aria-label="Video" />}
      </span>
      <button
        type="button"
        ref={setActivatorNodeRef}
        aria-label={`Mover ${item.name} (posición ${index + 1} de ${total})`}
        disabled={disabled}
        className={cn(galleryButtonClass, "absolute right-1.5 top-1.5 cursor-grab touch-none active:cursor-grabbing")}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-3.5 w-3.5" aria-hidden />
      </button>

      {item.badge && <span className={cn("absolute inset-x-1 bottom-8 truncate rounded px-1 py-0.5 text-[10px] font-medium", item.badge.className)}>{item.badge.text}</span>}

      <div className="absolute inset-x-1.5 bottom-1.5 flex items-center justify-between">
        <div className="flex gap-1">
          <button type="button" className={galleryButtonClass} onClick={onLeft} disabled={disabled || index === 0} aria-label={`Mover ${item.name} antes`}>
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button type="button" className={galleryButtonClass} onClick={onRight} disabled={disabled || index === total - 1} aria-label={`Mover ${item.name} después`}>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
        <div className="flex gap-1">
          <button type="button" className={galleryButtonClass} onClick={onView} aria-label={`Ver ${item.name}`} title="Ver">
            <Eye className="h-3.5 w-3.5" aria-hidden />
          </button>
          {onRename && (
            <button type="button" className={galleryButtonClass} onClick={onRename} disabled={disabled} aria-label={`Renombrar ${item.name}`} title="Renombrar">
              <Pencil className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
          {extras}
          <button type="button" className={cn(galleryButtonClass, "hover:bg-danger")} onClick={onRemove} disabled={disabled} aria-label={`Quitar ${item.name} de la galería`}>
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      </div>
    </li>
  );
}
