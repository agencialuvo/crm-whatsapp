"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, FileText, Film, ImagePlus, Pencil, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { EnviosList, useImageUpload } from "@/components/medios/image-upload";
import { MediaPickerDialog } from "@/components/medios/media-picker";
import {
  formatBytes,
  resumenDeLimites,
  resumenDeLimitesIcono,
  resumenDeLimitesImagen,
  type MedioDto,
  type MedioTipo,
} from "@/lib/medios";
import { origenDeVista } from "@/lib/medios-estado";
import { cn } from "@/lib/utils";

/**
 * El campo ESTÁNDAR para elegir un archivo audiovisual en cualquier formulario, con la misma presentación que la
 * biblioteca de Medios y el CRUD completo:
 * - Crear: arrastrar un archivo sobre el campo, o «Subir / elegir» y subir uno nuevo en la ventana de la biblioteca.
 * - Ver: miniatura en la tarjeta y «Ver» para abrirlo grande (imagen, video con controles o PDF).
 * - Actualizar: «Cambiar» (otro archivo de la biblioteca o uno nuevo) y «Renombrar» (cambia el nombre en la biblioteca).
 * - Eliminar: «Quitar» lo saca del formulario; borrarlo de la biblioteca se hace en la ventana de elegir (o en Medios).
 * El archivo SIEMPRE vive en la biblioteca de Medios: aquí nunca se escribe una URL a mano.
 */

/** Lo elegido: id en la biblioteca y URL con la que se pinta. El resto se completa solo si falta. */
export type MedioElegido = { id: string; url: string };

export type TiposDeCampo = "imagen" | "icono" | "multimedia";

const ETIQUETA_TIPO: Record<MedioTipo, string> = { image: "Imagen", video: "Video", document: "PDF" };

/** ¿Lo que se arrastra trae archivos (y no, por ejemplo, texto seleccionado)? */
function traeArchivos(e: React.DragEvent): boolean {
  return Array.from(e.dataTransfer.types).includes("Files");
}

/* ---------- datos del archivo elegido (nombre, tipo, peso) ---------- */

let cacheLista: { en: number; promesa: Promise<MedioDto[]> } | null = null;

/** La biblioteca, pedida una sola vez por ráfaga (varios campos en un formulario comparten la misma respuesta). */
function pedirBiblioteca(): Promise<MedioDto[]> {
  const ahora = Date.now();
  if (cacheLista && ahora - cacheLista.en < 10_000) return cacheLista.promesa;
  const promesa = apiFetch<{ medios: MedioDto[] }>("/api/medios")
    .then((r) => r.medios)
    .catch((err) => {
      cacheLista = null;
      throw err;
    });
  cacheLista = { en: ahora, promesa };
  return promesa;
}

/** Los detalles del archivo elegido. Si recién se subió/eligió ya vienen completos; si no, se leen de la biblioteca. */
function useDetalle(id: string | null, inicial: MedioDto | null) {
  const [detalle, setDetalle] = useState<MedioDto | null>(inicial);
  useEffect(() => {
    if (!id) {
      setDetalle(null);
      return;
    }
    if (detalle?.id === id) return;
    let vivo = true;
    void pedirBiblioteca()
      .then((lista) => {
        if (vivo) setDetalle(lista.find((m) => m.id === id) ?? null);
      })
      .catch(() => {
        /* sin detalle: la tarjeta se pinta con la imagen y sin nombre */
      });
    return () => {
      vivo = false;
    };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  return [detalle, setDetalle] as const;
}

/* ---------- presentación compartida ---------- */

/** El cuadro de vista previa de un archivo (imagen, video o PDF), con la proporción de las tarjetas de Medios. */
export function MediaPreview({
  tipo,
  src,
  nombre,
  className,
  controls = false,
}: {
  tipo: MedioTipo | null;
  src: string;
  nombre: string;
  className?: string;
  controls?: boolean;
}) {
  if (tipo === "document") {
    return (
      <div className={cn("flex flex-col items-center justify-center gap-1 bg-muted text-text-3", className)}>
        <FileText className="h-9 w-9" strokeWidth={1.5} aria-hidden />
        <span className="text-xs font-semibold">PDF</span>
      </div>
    );
  }
  if (tipo === "video") {
    return (
      <div className={cn("relative bg-black", className)}>
        <video
          src={src}
          controls={controls}
          preload="metadata"
          muted={!controls}
          playsInline
          aria-label={`Vista previa de ${nombre}`}
          className="h-full w-full object-contain"
        />
        {!controls && <Film className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-white drop-shadow" aria-hidden />}
      </div>
    );
  }
  return (
    <div className={cn("bg-muted", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={`Vista previa de ${nombre}`} className="h-full w-full object-cover" />
    </div>
  );
}

/** «Ver»: el archivo grande, en una ventana (imagen, video con controles o PDF incrustado). */
export function MediaViewDialog({ nombre, tipo, src, onClose }: { nombre: string; tipo: MedioTipo; src: string; onClose: () => void }) {
  return (
    <Modal title={nombre} onClose={onClose} size="lg">
      {tipo === "document" ? (
        <iframe src={src} title={nombre} className="h-[60vh] w-full rounded-md border bg-card" />
      ) : (
        <MediaPreview tipo={tipo} src={src} nombre={nombre} controls className="flex max-h-[60vh] items-center justify-center overflow-hidden rounded-md [&>*]:max-h-[60vh] [&_img]:object-contain" />
      )}
      <ModalFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cerrar
        </Button>
      </ModalFooter>
    </Modal>
  );
}

/** «Renombrar»: cambia el nombre del archivo en la biblioteca (el mismo servicio que usa Medios). */
function RenombrarDialog({ medio, onClose, onRenamed }: { medio: MedioDto; onClose: () => void; onRenamed: (m: MedioDto) => void }) {
  return <RenombrarForm id={medio.id} nombreInicial={medio.nombre} onClose={onClose} onRenamed={(r) => onRenamed(r)} />;
}

/**
 * «Renombrar» para quien solo conoce el id del archivo (galerías): si no se pasa el nombre actual, se lee de la biblioteca.
 * Devuelve el nombre nuevo para que quien lo usa actualice lo que muestra.
 */
export function RenombrarMedioDialog({ id, nombre, onClose, onRenamed }: { id: string; nombre?: string; onClose: () => void; onRenamed: (nombre: string) => void }) {
  const [actual, setActual] = useState<string | null>(nombre ?? null);
  useEffect(() => {
    if (actual !== null) return;
    let vivo = true;
    void pedirBiblioteca()
      .then((lista) => vivo && setActual(lista.find((m) => m.id === id)?.nombre ?? ""))
      .catch(() => vivo && setActual(""));
    return () => {
      vivo = false;
    };
  }, [id, actual]);
  if (actual === null) return null;
  return <RenombrarForm id={id} nombreInicial={actual} onClose={onClose} onRenamed={(r) => onRenamed(r.nombre)} />;
}

function RenombrarForm({ id, nombreInicial, onClose, onRenamed }: { id: string; nombreInicial: string; onClose: () => void; onRenamed: (m: MedioDto) => void }) {
  const [nombre, setNombre] = useState(nombreInicial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    const limpio = nombre.trim();
    if (!limpio) return setError("Escribe un nombre");
    if (limpio === nombreInicial) return onClose();
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ medio: MedioDto }>(`/api/medios/${id}`, { method: "PATCH", json: { nombre: limpio } });
      cacheLista = null;
      onRenamed(r.medio);
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="Renombrar archivo" onClose={onClose} busy={busy} size="sm">
      <form onSubmit={guardar} noValidate className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="media-rename">Nombre</Label>
          <Input id="media-rename" value={nombre} maxLength={120} onChange={(e) => setNombre(e.target.value)} disabled={busy} />
        </div>
        {error && (
          <p role="alert" className="text-xs text-danger-text">
            {error}
          </p>
        )}
        <ModalFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Guardando…" : "Guardar"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

/* ---------- el campo ---------- */

export function MediaField({
  id,
  value,
  onChange,
  tipos = "imagen",
  label,
  disabled,
  error,
  hint,
  filtrar,
}: {
  id: string;
  value: MedioElegido | null;
  /** Recibe el archivo elegido o `null` al quitarlo. `medio` trae todos los detalles cuando acaba de elegirse o subirse. */
  onChange: (value: MedioElegido | null, medio?: MedioDto) => void;
  /** Qué se admite: solo imágenes (por defecto), imágenes y SVG (iconos), o imágenes, videos y PDF. */
  tipos?: TiposDeCampo;
  /** El título del campo; por defecto «Imagen (opcional)» o «Archivo (opcional)». */
  label?: string;
  disabled?: boolean;
  error?: string;
  /** Texto de ayuda bajo el campo; por defecto, los límites de peso del tipo. */
  hint?: string;
  /** Qué medios se ofrecen en la ventana de elegir (p. ej. solo los enviables por WhatsApp). */
  filtrar?: (medio: MedioDto) => boolean;
}) {
  const multimedia = tipos === "multimedia";
  const cosa = multimedia ? "archivo" : "imagen";
  const [open, setOpen] = useState(false);
  const [viendo, setViendo] = useState(false);
  const [renombrando, setRenombrando] = useState(false);
  const [arrastrando, setArrastrando] = useState(false);
  const [detalle, setDetalle] = useDetalle(value?.id ?? null, null);
  const { envios, subir, descartar, subiendo } = useImageUpload(
    (m) => {
      setDetalle(m);
      onChange({ id: m.id, url: m.ruta }, m);
    },
    { svg: tipos === "icono", multimedia }
  );
  const bloqueado = disabled || subiendo;
  const tituloId = `${id}-titulo`;
  const nombre = detalle?.nombre ?? "Archivo elegido";
  const tipo: MedioTipo | null = detalle?.tipo ?? (value ? "image" : null);
  const src = detalle ? origenDeVista(detalle) : (value?.url ?? "");
  const limites = hint ?? (multimedia ? resumenDeLimites() : tipos === "icono" ? resumenDeLimitesIcono() : resumenDeLimitesImagen());

  return (
    // Un grupo con su título: la etiqueta NO se asocia al botón (su nombre accesible debe ser «Elegir …»).
    <div className="space-y-1.5" role="group" aria-labelledby={tituloId}>
      <Label id={tituloId}>{label ?? (multimedia ? "Archivo (opcional)" : "Imagen (opcional)")}</Label>
      <div
        className="relative"
        onDragEnter={(e) => {
          if (!bloqueado && traeArchivos(e)) setArrastrando(true);
        }}
        onDragOver={(e) => {
          if (!bloqueado && traeArchivos(e)) e.preventDefault();
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setArrastrando(false);
        }}
        onDrop={(e) => {
          if (bloqueado || !traeArchivos(e)) return;
          e.preventDefault();
          setArrastrando(false);
          void subir(Array.from(e.dataTransfer.files));
        }}
      >
        {value ? (
          <div className="overflow-hidden rounded-md border bg-subtle">
            <MediaPreview tipo={tipo} src={src} nombre={nombre} className="flex aspect-[16/9] items-center justify-center [&>*]:max-h-full" />
            <div className="flex items-center justify-between gap-2 border-t px-3 py-1.5">
              <p className="min-w-0 truncate text-sm font-medium" title={nombre}>
                {nombre}
              </p>
              {detalle && (
                <span className="shrink-0 text-xs text-text-3">
                  {ETIQUETA_TIPO[detalle.tipo]} · {formatBytes(detalle.bytes)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t p-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setViendo(true)} disabled={bloqueado}>
                <Eye className="h-4 w-4" aria-hidden />
                Ver
              </Button>
              <Button id={id} type="button" variant="outline" size="sm" onClick={() => setOpen(true)} disabled={bloqueado}>
                <ImagePlus className="h-4 w-4" aria-hidden />
                Cambiar {cosa}
              </Button>
              {detalle && (
                <Button type="button" variant="outline" size="sm" onClick={() => setRenombrando(true)} disabled={bloqueado}>
                  <Pencil className="h-4 w-4" aria-hidden />
                  Renombrar
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onChange(null)}
                disabled={bloqueado}
                className="text-danger-text hover:text-danger-text"
              >
                <X className="h-4 w-4" aria-hidden />
                Quitar
              </Button>
              <span className="text-xs text-text-3">o arrastra {multimedia ? "otro archivo" : "otra imagen"} aquí</span>
            </div>
          </div>
        ) : (
          <button
            id={id}
            type="button"
            onClick={() => setOpen(true)}
            disabled={bloqueado}
            className={cn(
              "flex w-full flex-col items-center gap-1 rounded-md border border-dashed px-4 py-5 text-sm text-text-2 transition-colors",
              "hover:border-brand hover:bg-brand-tint hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
              error && "border-danger"
            )}
          >
            <ImagePlus className="h-6 w-6" strokeWidth={1.6} aria-hidden />
            <span className="font-semibold">Elegir {cosa}</span>
            <span className="text-xs text-text-3">De tu biblioteca o arrastra {multimedia ? "uno nuevo" : "una nueva"} aquí</span>
          </button>
        )}

        {arrastrando && (
          <div
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-brand bg-brand-tint"
            aria-hidden
          >
            <p className="flex items-center gap-2 text-sm font-semibold text-brand">
              <Upload className="h-5 w-5" /> Suelta {multimedia ? "el archivo" : "la imagen"} para subirl{multimedia ? "o" : "a"}
            </p>
          </div>
        )}
      </div>

      <p className="text-xs text-text-3">{limites}</p>
      <EnviosList envios={envios} onDismiss={descartar} />
      {error && (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      )}

      {open &&
        createPortal(
          <MediaPickerDialog
            selectedId={value?.id ?? null}
            permitirSvg={tipos === "icono"}
            multimedia={multimedia}
            filtrar={filtrar}
            onClose={() => setOpen(false)}
            // Borrado de la biblioteca = ya no existe: se quita del formulario al instante.
            onDeleted={(borrado) => {
              cacheLista = null;
              if (value?.id === borrado) onChange(null);
            }}
            onPick={(m) => {
              setDetalle(m);
              onChange({ id: m.id, url: m.ruta }, m);
              setOpen(false);
            }}
          />,
          document.body
        )}
      {viendo && value && createPortal(<MediaViewDialog nombre={nombre} tipo={tipo ?? "image"} src={src} onClose={() => setViendo(false)} />, document.body)}
      {renombrando &&
        detalle &&
        createPortal(
          <RenombrarDialog
            medio={detalle}
            onClose={() => setRenombrando(false)}
            onRenamed={(m) => {
              setDetalle(m);
              setRenombrando(false);
            }}
          />,
          document.body
        )}
    </div>
  );
}

/**
 * Compatibilidad: el campo «Imagen» de los formularios (servicios, ofertas, equipo, eventos, perfil, fidelidad) ahora es
 * el campo estándar de archivos, en su variante de imágenes (o iconos con SVG).
 */
export function MediaImageField({
  permitirSvg = false,
  ...props
}: Omit<React.ComponentProps<typeof MediaField>, "tipos"> & { permitirSvg?: boolean }) {
  return <MediaField {...props} tipos={permitirSvg ? "icono" : "imagen"} />;
}
