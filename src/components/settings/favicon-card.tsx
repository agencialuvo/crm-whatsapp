"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { Images, ImageUp, Trash2 } from "lucide-react";
import type { Branding } from "@/lib/branding";
import {
  faviconHref,
  FAVICON_MIMES,
  MAX_FAVICON_BYTES,
} from "@/lib/favicon";
import { DEFAULT_FAVICON_SRC } from "@/lib/favicon-default";
import { Button } from "@/components/ui/button";
import { MediaPickerDialog } from "@/components/medios/media-picker";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * El icono de la pestaña.
 *
 * Se muestra SIEMPRE una vista previa: sin logo subido, la del icono de la
 * agencia (el predeterminado). Así queda claro que la instancia ya tiene uno y
 * que subir algo es reemplazarlo, no estrenarlo.
 */
export function FaviconCard({ branding }: { branding: Branding }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [subiendo, setSubiendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cambia con cada carga para que la vista previa no se quede con la anterior.
  const [rev, setRev] = useState(0);
  const [actual, setActual] = useState(branding.favicon);

  // Sin logo propio se ve el de Agencia Luvo, el mismo que lleva la pestaña.
  const src = actual
    ? `${faviconHref({ ...branding, favicon: actual })}&r=${rev}`
    : DEFAULT_FAVICON_SRC;

  const [galeria, setGaleria] = useState(false);

  /**
   * Elegir el logo de la galería de Medios. La imagen se baja, se reduce a un icono (máx. 256 px, PNG) en el
   * navegador —las fotos de la galería casi siempre pesan más que el tope del icono— y se sube por la misma ruta
   * que un archivo propio. Un SVG pequeño se sube tal cual.
   */
  async function elegirDeGaleria(medio: { id: string; mime: string }) {
    setGaleria(false);
    setError(null);
    setSubiendo(true);
    try {
      const r = await fetch(`/api/medios/${medio.id}/archivo`);
      if (!r.ok) throw new Error("No se pudo leer esa imagen de la galería");
      const original = await r.blob();
      let archivo: Blob = original;
      if (!(medio.mime === "image/svg+xml" && original.size <= MAX_FAVICON_BYTES)) {
        const bmp = await createImageBitmap(original);
        const k = Math.min(1, 256 / Math.max(bmp.width, bmp.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bmp.width * k));
        canvas.height = Math.max(1, Math.round(bmp.height * k));
        canvas.getContext("2d")?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        const png = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
        if (!png) throw new Error("No se pudo preparar la imagen");
        archivo = png;
      }
      setSubiendo(false);
      await subir(new File([archivo], "logo", { type: archivo.type || "image/png" }));
    } catch (err) {
      setSubiendo(false);
      setError(err instanceof Error ? err.message : "No se pudo usar esa imagen");
    }
  }

  async function subir(file: File) {
    setError(null);
    if (file.size > MAX_FAVICON_BYTES) {
      setError(
        `El icono no puede pasar de ${Math.round(MAX_FAVICON_BYTES / 1024)} KB.`
      );
      return;
    }
    setSubiendo(true);
    const res = await fetch("/api/settings/branding/favicon", {
      method: "PUT",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: file,
    }).catch(() => null);
    setSubiendo(false);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(data?.error?.message ?? "No se pudo subir el icono");
      return;
    }
    const data = (await res.json()) as { favicon: Branding["favicon"] };
    setActual(data.favicon);
    setRev((v) => v + 1);
    router.refresh(); // el layout raíz vuelve a emitir el <link rel="icon">
  }

  async function quitar() {
    setError(null);
    setSubiendo(true);
    const res = await fetch("/api/settings/branding/favicon", {
      method: "DELETE",
    }).catch(() => null);
    setSubiendo(false);
    if (!res?.ok) {
      setError("No se pudo quitar el icono");
      return;
    }
    setActual(null);
    setRev((v) => v + 1);
    router.refresh();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Logo del negocio</CardTitle>
        <p className="text-sm text-text-3">
          Se ve en la pestaña del navegador y en la barra lateral del CRM.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-4">
          {/* Sin next/image a propósito: es un archivo servido por una ruta
              propia, de 64 px y ya optimizado. Pasarlo por el optimizador
              sería trabajo de servidor para no ahorrar nada. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt="Vista previa del icono de la pestaña"
            width={48}
            height={48}
            className="h-12 w-12 rounded-lg border bg-card object-contain"
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm">
              {actual ? "Logo propio" : "Icono de Agencia Luvo"}
            </p>
            <p className="mt-0.5 text-xs text-text-3">
              {actual
                ? "Reemplaza al de Agencia Luvo en la pestaña y en la barra lateral. Puedes quitarlo para volver a él."
                : "Es el icono predeterminado de la pestaña. Sube tu logo para reemplazarlo."}
            </p>
          </div>
        </div>

        <input
          ref={input}
          type="file"
          accept={FAVICON_MIMES.join(",")}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            // Se limpia el valor para que subir el MISMO archivo dos veces
            // vuelva a disparar el evento.
            e.target.value = "";
            if (f) void subir(f);
          }}
        />

        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={subiendo}
            onClick={() => input.current?.click()}
          >
            <ImageUp className="h-4 w-4" />
            {subiendo ? "Subiendo…" : actual ? "Cambiar logo" : "Subir logo"}
          </Button>
          <Button variant="secondary" disabled={subiendo} onClick={() => setGaleria(true)}>
            <Images className="h-4 w-4" /> Elegir de la galería
          </Button>
          {actual && (
            <Button variant="ghost" disabled={subiendo} onClick={() => void quitar()}>
              <Trash2 className="h-4 w-4" /> Quitar
            </Button>
          )}
        </div>

        <p className="text-xs text-text-3">
          PNG, SVG, ICO, JPEG o WebP, hasta{" "}
          {Math.round(MAX_FAVICON_BYTES / 1024)} KB. Cuadrado y con fondo
          transparente se ve mejor: se dibuja sobre tu color de acento.
        </p>

        {error && <p className="text-sm text-destructive">{error}</p>}
        {galeria &&
          createPortal(
            <MediaPickerDialog
              selectedId={null}
              permitirSvg
              onClose={() => setGaleria(false)}
              onPick={(m) => void elegirDeGaleria(m)}
            />,
            document.body
          )}
      </CardContent>
    </Card>
  );
}
