"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { Eye, Images, ImageUp, Pencil, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MediaPickerDialog } from "@/components/medios/media-picker";
import { MediaViewDialog } from "@/components/medios/media-field";

export type StoredAsset = { mime: string; version: number; nombre?: string } | null;

const FORMAT_LABEL: Record<string, string> = {
  "image/png": "PNG",
  "image/svg+xml": "SVG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP",
  "image/x-icon": "ICO",
  "image/vnd.microsoft.icon": "ICO",
};

/** Formato, peso y dimensiones del archivo propio (leídos del archivo que de verdad se sirve). */
function useFileInfo(src: string | null) {
  const [info, setInfo] = useState<string | null>(null);
  useEffect(() => {
    if (!src) {
      setInfo(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(src);
        if (!res.ok) throw new Error();
        const blob = await res.blob();
        const parts = [FORMAT_LABEL[blob.type] ?? blob.type.replace("image/", "").toUpperCase(), `${Math.max(1, Math.round(blob.size / 1024))} KB`];
        const dims = await new Promise<string | null>((ok) => {
          const url = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = () => {
            URL.revokeObjectURL(url);
            ok(img.naturalWidth && img.naturalHeight ? `${img.naturalWidth}×${img.naturalHeight} px` : null);
          };
          img.onerror = () => {
            URL.revokeObjectURL(url);
            ok(null);
          };
          img.src = url;
        });
        if (dims) parts.push(dims);
        if (!cancelled) setInfo(parts.join(" · "));
      } catch {
        if (!cancelled) setInfo(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [src]);
  return info;
}

/**
 * Tarjeta CRUD de un archivo de marca (logo o favicon): ver, subir, cambiar, elegir de la galería y eliminar.
 * El estado sale SOLO de lo guardado (`initial`, de `metadata.branding`): nunca se muestra como propio un archivo de respaldo.
 */
export function BrandAssetCard({
  noun,
  title,
  description,
  endpoint,
  field,
  initial,
  hrefOf,
  accept,
  maxBytes,
  maxPx,
  square,
  limitsText,
  preview,
  emptyNote,
  ownNote,
}: {
  noun: "logo" | "favicon";
  title: string;
  description: string;
  /** Ruta de la API (PUT sube, DELETE quita). */
  endpoint: string;
  /** Clave de la respuesta del PUT. */
  field: "logo" | "favicon";
  initial: StoredAsset;
  hrefOf: (asset: { version: number }) => string;
  accept: string;
  maxBytes: number;
  /** Lado máximo al reducir una imagen de la galería. */
  maxPx: number;
  /** Recorta al cuadrado al reducir (favicon). */
  square?: boolean;
  limitsText: string;
  /** Qué se ve: la URL propia o `null` si no hay. */
  preview: (ownSrc: string | null) => React.ReactNode;
  emptyNote: string;
  ownNote: string;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"subir" | "quitar" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actual, setActual] = useState<StoredAsset>(initial);
  const [galeria, setGaleria] = useState(false);
  const [confirmar, setConfirmar] = useState(false);
  const [viendo, setViendo] = useState(false);
  const [renombrando, setRenombrando] = useState(false);

  // Si la página vuelve a pasar lo guardado (tras `router.refresh()`), esa es la verdad.
  useEffect(() => {
    setActual(initial);
  }, [initial?.version, initial?.mime]); // eslint-disable-line react-hooks/exhaustive-deps

  const ownSrc = actual ? hrefOf(actual) : null;
  const info = useFileInfo(ownSrc);
  const hasOwn = actual !== null;
  const Noun = noun === "logo" ? "logo" : "favicon";

  async function subir(file: Blob, desdeGaleria = false) {
    setError(null);
    setNotice(null);
    if (file.size > maxBytes) {
      setError(`El ${Noun} no puede pasar de ${Math.round(maxBytes / 1024)} KB.`);
      return;
    }
    setBusy("subir");
    const res = await fetch(endpoint, {
      method: "PUT",
      headers: {
        "content-type": file.type || "application/octet-stream",
        // Elegido de la galería: ya está en Medios, el servidor no lo copia otra vez.
        ...(desdeGaleria ? { "x-origen": "galeria" } : {}),
      },
      body: file,
    }).catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      setError(data?.error?.message ?? `No se pudo subir el ${Noun}`);
      return;
    }
    const data = (await res.json()) as Record<string, StoredAsset>;
    setActual(data[field] ?? null);
    setNotice(hasOwn ? `${cap(Noun)} actualizado.` : `${cap(Noun)} subido.`);
    router.refresh();
  }

  /** De la galería: se baja y, si pesa de más o no es del tipo, se reduce en el navegador (PNG) antes de subirlo. */
  async function elegirDeGaleria(medio: { id: string; mime: string }) {
    setGaleria(false);
    setError(null);
    setNotice(null);
    setBusy("subir");
    try {
      const r = await fetch(`/api/medios/${medio.id}/archivo`);
      if (!r.ok) throw new Error("No se pudo leer esa imagen de la galería");
      const original = await r.blob();
      let archivo: Blob = original;
      const raster = medio.mime !== "image/svg+xml";
      if (original.size > maxBytes || (raster && (original.size > 96 * 1024 || square))) {
        const bmp = await createImageBitmap(original);
        const k = Math.min(1, maxPx / Math.max(bmp.width, bmp.height));
        const w = Math.max(1, Math.round(bmp.width * k));
        const h = Math.max(1, Math.round(bmp.height * k));
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        if (square) {
          const side = Math.min(bmp.width, bmp.height);
          canvas.width = canvas.height = Math.min(maxPx, side);
          ctx?.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
        } else {
          canvas.width = w;
          canvas.height = h;
          ctx?.drawImage(bmp, 0, 0, w, h);
        }
        const png = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
        if (!png) throw new Error("No se pudo preparar la imagen");
        archivo = png;
      }
      setBusy(null);
      await subir(archivo, true);
    } catch (err) {
      setBusy(null);
      setError(err instanceof Error ? err.message : "No se pudo usar esa imagen");
    }
  }

  async function eliminar() {
    setConfirmar(false);
    setError(null);
    setNotice(null);
    setBusy("quitar");
    const res = await fetch(endpoint, { method: "DELETE" }).catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      setError(`No se pudo eliminar el ${Noun}`);
      return;
    }
    setActual(null);
    setNotice(`${cap(Noun)} eliminado. ${emptyNote}`);
    router.refresh();
  }

  const disabled = busy !== null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* La misma tarjeta que el campo de archivos de los formularios y que Medios: vista previa, nombre/estado y acciones. */}
        <div className="flex items-center gap-4 rounded-md border bg-subtle p-3">
          {preview(ownSrc)}
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-sm font-medium">{hasOwn ? (actual?.nombre ?? `${cap(Noun)} propio`) : `Sin ${Noun} propio`}</p>
            <p className="text-xs text-text-3">{hasOwn ? (info ?? "Leyendo detalles…") : emptyNote}</p>
            {hasOwn && <p className="text-xs text-text-3">{ownNote}</p>}
          </div>
        </div>

        <input
          ref={input}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void subir(f);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          {hasOwn && ownSrc && (
            <Button variant="outline" disabled={disabled} onClick={() => setViendo(true)}>
              <Eye className="h-4 w-4" /> Ver
            </Button>
          )}
          {hasOwn && (
            <Button variant="outline" disabled={disabled} onClick={() => setRenombrando(true)}>
              <Pencil className="h-4 w-4" /> Renombrar
            </Button>
          )}
          <Button variant="secondary" disabled={disabled} onClick={() => input.current?.click()}>
            <ImageUp className="h-4 w-4" />
            {busy === "subir" ? "Subiendo…" : hasOwn ? `Cambiar ${Noun}` : `Subir ${Noun}`}
          </Button>
          <Button variant="secondary" disabled={disabled} onClick={() => setGaleria(true)}>
            <Images className="h-4 w-4" /> Elegir de la biblioteca
          </Button>
          {hasOwn &&
            (confirmar ? (
              <span className="flex items-center gap-2 text-sm">
                ¿Eliminar {Noun}?
                <Button variant="destructive" size="sm" disabled={disabled} onClick={() => void eliminar()}>
                  Sí, eliminar
                </Button>
                <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirmar(false)}>
                  Cancelar
                </Button>
              </span>
            ) : (
              <Button variant="ghost" disabled={disabled} onClick={() => setConfirmar(true)}>
                <X className="h-4 w-4" /> {busy === "quitar" ? "Quitando…" : "Quitar"}
              </Button>
            ))}
        </div>
        <p className="text-xs text-text-3">{limitsText}</p>
        {notice && (
          <p role="status" className="text-sm text-text-2">
            {notice}
          </p>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        {viendo && ownSrc && createPortal(<MediaViewDialog nombre={actual?.nombre ?? cap(noun)} tipo="image" src={ownSrc} onClose={() => setViendo(false)} />, document.body)}
        {renombrando && actual && (
          <RenombrarAsset
            inicial={actual.nombre ?? `${cap(Noun)} propio`}
            endpoint={endpoint}
            field={field}
            onClose={() => setRenombrando(false)}
            onRenamed={(a) => {
              setActual(a);
              setRenombrando(false);
              setNotice("Nombre actualizado.");
              router.refresh();
            }}
          />
        )}
        {galeria &&
          createPortal(
            <MediaPickerDialog selectedId={null} permitirSvg onClose={() => setGaleria(false)} onPick={(m) => void elegirDeGaleria(m)} />,
            document.body
          )}
      </CardContent>
    </Card>
  );
}

function RenombrarAsset({
  inicial,
  endpoint,
  field,
  onClose,
  onRenamed,
}: {
  inicial: string;
  endpoint: string;
  field: "logo" | "favicon";
  onClose: () => void;
  onRenamed: (a: StoredAsset) => void;
}) {
  const [nombre, setNombre] = useState(inicial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    const limpio = nombre.trim();
    if (!limpio) return setError("Escribe un nombre");
    if (limpio === inicial) return onClose();
    setBusy(true);
    setError(null);
    const res = await fetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ nombre: limpio }) }).catch(() => null);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      setError(data?.error?.message ?? "No se pudo renombrar");
      setBusy(false);
      return;
    }
    const data = (await res.json()) as Record<string, StoredAsset>;
    onRenamed(data[field] ?? null);
  }

  return (
    <Modal title="Renombrar archivo" onClose={onClose} busy={busy} size="sm">
      <form onSubmit={guardar} noValidate className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="brand-rename">Nombre</Label>
          <Input id="brand-rename" value={nombre} maxLength={120} onChange={(e) => setNombre(e.target.value)} disabled={busy} />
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

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
