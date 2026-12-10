import type { MessageMediaDto } from "@/lib/types";

/**
 * Cómo se pinta una imagen o un sticker en el hilo (puro, para probarlo sin navegador).
 *
 * Un sticker llega como `image/webp`, a veces animado, y sin pie de foto: no se pinta como una foto (sin marco ni
 * lupa, más chico, con su texto alternativo propio). Y NUNCA se entrega a `<img>` algo que no sea una imagen
 * (un MIME ajeno o un adjunto todavía sin copiar): el navegador lo muestra como el icono de «imagen rota».
 */
export type ImageBlockView = {
  variant: "sticker" | "image";
  /** `false` = no hay imagen que pintar: se muestra un aviso en texto en vez de `<img>`. */
  renderable: boolean;
  alt: string;
  /** Aviso cuando no se pinta (o cuando la carga falla en el navegador). */
  fallback: string;
};

export function imageBlockView(
  media: Pick<MessageMediaDto, "kind" | "mimeType" | "caption" | "fetchStatus">
): ImageBlockView {
  const sticker = media.kind === "sticker";
  const noun = sticker ? "Sticker" : "Imagen";
  const mimeOk = !media.mimeType || /^image\//i.test(media.mimeType);
  const renderable = media.fetchStatus === "available" && mimeOk;
  return {
    variant: sticker ? "sticker" : "image",
    renderable,
    alt: sticker ? "Sticker" : media.caption?.trim() || "Imagen",
    fallback:
      media.fetchStatus === "failed"
        ? `${noun} — contenido no disponible`
        : media.fetchStatus === "pending"
          ? `${noun} — descargando…`
          : `${noun} — no se puede mostrar`,
  };
}
