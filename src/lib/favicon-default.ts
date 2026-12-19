import defaultFavicon from "@/medios/lia-favicon.png";
import defaultLogo from "@/medios/lia-logo.png";
import { faviconHref } from "./favicon";
import type { Branding } from "./branding";

/**
 * El icono de la pestaña por defecto: el de LIA
 * (`src/medios/lia-favicon.png`). Next lo publica con nombre con hash,
 * así que se puede cachear para siempre y no pasa por la API.
 *
 * Es el icono mientras la persona NO suba el suyo en Ajustes → Marca; en cuanto
 * lo sube, manda el suyo, y al quitarlo se vuelve a este.
 */
export const DEFAULT_FAVICON_SRC: string = srcOf(defaultFavicon);

/** El logo completo de LIA (símbolo y nombre), para el inicio de sesión y la barra lateral. */
export const DEFAULT_LOGO_SRC: string = srcOf(defaultLogo);

/** Next entrega un objeto `{ src }`; Vitest, la ruta. */
function srcOf(asset: unknown): string {
  return typeof asset === "string" ? asset : (asset as { src: string }).src;
}

/** Qué icono lleva la pestaña: el subido por el negocio, o si no, el de LIA. */
export function tabIconHref(branding: Pick<Branding, "name" | "accent" | "favicon">): string {
  return branding.favicon ? faviconHref(branding) : DEFAULT_FAVICON_SRC;
}
