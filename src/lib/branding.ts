import { DEFAULT_CURRENCY, isCurrency, type Currency } from "@/lib/money";
import { isValidTimeZone } from "@/lib/time/slots";

/**
 * Los acentos por defecto anteriores. Se guardaban solo con cualquier cambio de la
 * marca (nombre, zona horaria), así que se leen como «sin color propio».
 */
const LEGACY_DEFAULT_ACCENTS = ["#0328ba", "#10b981"];
/** El nombre por defecto anterior; se guardaba igual, sin que nadie lo eligiera. */
export const LEGACY_DEFAULT_NAME = "AGENCIA LUVO";

/**
 * White-label: nombre del CRM, acento y moneda por organización.
 * Presets sobrios del sistema Atlas; para un color personalizado se derivan
 * hover/soft/tint/text y la tinta encima (blanca o casi negra) pasa AA.
 */

export type AccentSet = {
  accent: string;
  hover: string;
  soft: string;
  tint: string;
  text: string;
  /** Tinta legible ENCIMA del acento (botones, badges). */
  fg: string;
};

/**
 * Icono subido. Solo el tipo y una versión: el binario vive en el volumen de
 * medios, porque `organization.metadata` se lee en CADA render de página y
 * meter ahí un archivo en base64 haría pagar ese peso en todas.
 */
export type BrandingFavicon = {
  mime: string;
  /**
   * Marca de tiempo de la carga. Es lo que hace que el navegador suelte el
   * icono anterior. No es un contador a propósito: al quitar el icono no queda
   * dónde recordar por cuál íbamos, y reiniciar en 1 repetiría una URL ya
   * cacheada con OTRO logo dentro.
   */
  version: number;
  /** Nombre que le puso el negocio al archivo («Renombrar»). Solo se muestra; al subir otro archivo se pierde. */
  nombre?: string;
};

export type Branding = {
  name: string;
  accent: string; // hex del acento base elegido
  /** Moneda del negocio: la única que el tablero suma. */
  currency: Currency;
  /** `null` = se dibuja con la inicial sobre el acento (ver `lib/favicon`). */
  favicon: BrandingFavicon | null;
  /**
   * Logo propio del negocio (barra lateral e inicio de sesión), distinto del icono de la pestaña. Opcional: sin él se
   * usa el icono subido (`favicon`), como siempre, así que quien ya tenía uno no ve cambio alguno.
   */
  logo?: BrandingFavicon | null;
  /**
   * Zona horaria del negocio (IANA). Opcional: sin ella manda la que ya tuviera la agenda
   * (`calendar_settings`), y sin ninguna, la de por defecto. Define qué día es «hoy» y cómo se
   * agrupan los días de reportes, gastos y citas.
   */
  timezone?: string | null;
};

export const DEFAULT_BRANDING: Branding = {
  name: "LIA",
  // El verde de LIA. Cada negocio lo cambia en Configuración → Marca.
  accent: "#088a7c",
  currency: DEFAULT_CURRENCY,
  favicon: null,
};

/**
 * Presets. El primero es la identidad de LIA; los demás siguen disponibles para
 * quien quiera otro color.
 */
export const ACCENT_PRESETS: Record<string, { label: string; set: AccentSet }> = {
  "#088a7c": {
    label: "Verde LIA",
    set: { accent: "#088a7c", hover: "#07776b", soft: "#d3eae7", tint: "#f0f8f7", text: "#066359", fg: "#ffffff" },
  },
  "#0d5bff": {
    label: "Azul eléctrico",
    set: { accent: "#0d5bff", hover: "#0a4de6", soft: "#d3e2ff", tint: "#ebf1ff", text: "#0038d8", fg: "#ffffff" },
  },
  "#3f5972": {
    label: "Azul acero",
    set: { accent: "#3f5972", hover: "#334a60", soft: "#dde5ee", tint: "#f3f6f9", text: "#2b4056", fg: "#ffffff" },
  },
  "#4b5563": {
    label: "Grafito",
    set: { accent: "#4b5563", hover: "#3b4350", soft: "#e2e5ea", tint: "#f4f5f7", text: "#333a45", fg: "#ffffff" },
  },
  "#3f6b66": {
    label: "Verde apagado",
    set: { accent: "#3f6b66", hover: "#335752", soft: "#dcebe8", tint: "#f2f8f6", text: "#2b4a46", fg: "#ffffff" },
  },
  "#5f5470": {
    label: "Ciruela",
    set: { accent: "#5f5470", hover: "#4d4459", soft: "#e6e1ec", tint: "#f6f4f8", text: "#443c52", fg: "#ffffff" },
  },
};

type Rgb = { r: number; g: number; b: number };

export function isValidHex(hex: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(hex);
}

function hexToRgb(hex: string): Rgb {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function rgbToHex({ r, g, b }: Rgb): string {
  const c = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Mezcla `color` hacia `target` en proporción t (0..1). */
function mix(color: Rgb, target: Rgb, t: number): Rgb {
  return {
    r: color.r + (target.r - color.r) * t,
    g: color.g + (target.g - color.g) * t,
    b: color.b + (target.b - color.b) * t,
  };
}

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const BLACK: Rgb = { r: 0, g: 0, b: 0 };

/** Luminancia relativa (WCAG). */
function luminance({ r, g, b }: Rgb): number {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Contraste WCAG entre dos colores. */
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
}

/** Tinta ENCIMA del acento: blanco solo si pasa AA (4.5:1), si no, casi negro. */
const INK_ON_LIGHT = "#0f172a";
const INK: Rgb = hexToRgb(INK_ON_LIGHT);
function inkOn(base: Rgb): string {
  return contrast(base, WHITE) >= 4.5 ? "#ffffff" : INK_ON_LIGHT;
}
/**
 * ¿Alguna de las dos tintas pasa AA? En los tonos medios (blanco entre 4.1 y
 * 4.5:1) ninguna llega, así que el relleno se sigue moviendo: se aclara en
 * oscuro (hasta que la tinta casi negra pase) y se oscurece en claro.
 */
function inkPasses(base: Rgb): boolean {
  return contrast(base, WHITE) >= 4.5 || contrast(base, INK) >= 4.5;
}

/**
 * Set completo para cualquier acento.
 *
 * Claro: preset exacto si existe; si no se deriva mezclando hacia blanco, y un
 * base demasiado claro se oscurece hasta contraste ≥ 3:1 con el fondo blanco.
 * La tinta encima es blanca solo si pasa AA; en un acento claro (un verde, un
 * amarillo) va casi negra.
 *
 */
export function resolveAccentSet(accentHex: string): AccentSet {

  const preset = ACCENT_PRESETS[accentHex.toLowerCase()];
  if (preset) return preset.set;
  if (!isValidHex(accentHex)) return ACCENT_PRESETS[DEFAULT_BRANDING.accent]!.set;

  let base = hexToRgb(accentHex.toLowerCase());
  // contraste con blanco = (1.05) / (L + 0.05); exigir ≥ 3
  while (1.05 / (luminance(base) + 0.05) < 3 && luminance(base) > 0.005) {
    base = mix(base, BLACK, 0.12);
  }
  while (!inkPasses(base) && luminance(base) > 0.005) {
    base = mix(base, BLACK, 0.12);
  }
  return {
    accent: rgbToHex(base),
    hover: rgbToHex(mix(base, BLACK, 0.16)),
    soft: rgbToHex(mix(base, WHITE, 0.82)),
    tint: rgbToHex(mix(base, WHITE, 0.94)),
    text: rgbToHex(mix(base, BLACK, 0.28)),
    fg: inkOn(base),
  };
}

/** Las variables CSS de un acento (las usa también la vista previa de Marca). */
export function accentVariables(s: AccentSet): Record<string, string> {
  // El acento como texto y como anillo de foco: el mismo color si contrasta lo
  // suficiente con el blanco; si no, su variante oscura.
  const onWhite = contrast(hexToRgb(s.accent), WHITE);
  const ink = onWhite >= 4.2 ? s.accent : s.text;
  const ring = onWhite >= 3 ? s.accent : s.hover;
  return {
    "--accent": s.accent,
    "--accent-hover": s.hover,
    "--accent-soft": s.soft,
    "--accent-tint": s.tint,
    "--accent-text": s.text,
    "--accent-fg": s.fg,
    "--accent-ink": ink,
    "--ring": ring,
  };
}

/**
 * CSS de variables para inyectar en el <head> (SSR, sin flash).
 *
 * El selector va duplicado (`:root:root`) a propósito: así gana en
 * especificidad a los bloques de globals.css sin depender del orden de carga.
 * La barra lateral (`.nav-panel`) usa este mismo acento: es clara, como la página.
 */
export function accentCssVariables(accentHex: string): string {
  const vars = accentVariables(resolveAccentSet(accentHex));
  return `:root:root{${Object.entries(vars).map(([k, v]) => `${k}:${v};`).join("")}}`;
}

/**
 * Nombre con el que el negocio se presenta al público: el de la marca (Perfil → «Nombre del negocio») si ya lo
 * escribió; si no, el de la organización (el que se creó al registrarse, p. ej. «Negocio de Nombre Apellido»).
 */
export function publicBusinessName(orgName: string, branding: Partial<Branding> | null | undefined): string {
  const saved = branding?.name?.trim().slice(0, 30);
  return saved && saved !== LEGACY_DEFAULT_NAME && saved !== DEFAULT_BRANDING.name ? saved : orgName;
}

function nombreDe(a: { nombre?: unknown }): { nombre?: string } {
  const n = typeof a.nombre === "string" ? a.nombre.trim().slice(0, 120) : "";
  return n ? { nombre: n } : {};
}

export function normalizeBranding(input: Partial<Branding> | null): Branding {
  const savedName = input?.name?.trim().slice(0, 30);
  const name = savedName && savedName !== LEGACY_DEFAULT_NAME ? savedName : DEFAULT_BRANDING.name;
  const saved = input?.accent && isValidHex(input.accent) ? input.accent.toLowerCase() : null;
  const accent = saved && !LEGACY_DEFAULT_ACCENTS.includes(saved) ? saved : DEFAULT_BRANDING.accent;
  const currency = isCurrency(input?.currency)
    ? input.currency
    : DEFAULT_BRANDING.currency;
  // El icono no se toca desde el formulario de marca: se sube y se quita por
  // su propia ruta. Un PUT de nombre/color no debe borrarlo de rebote.
  const f = input?.favicon;
  const favicon =
    f && typeof f.mime === "string" && Number.isFinite(f.version)
      ? { mime: f.mime, version: Math.max(1, Math.floor(f.version)), ...nombreDe(f) }
      : null;
  const l = input?.logo;
  const logo =
    l && typeof l.mime === "string" && Number.isFinite(l.version)
      ? { mime: l.mime, version: Math.max(1, Math.floor(l.version)), ...nombreDe(l) }
      : null;
  const tz = input?.timezone;
  const timezone = typeof tz === "string" && tz.trim() && isValidTimeZone(tz.trim()) ? tz.trim() : null;
  return { name, accent, currency, favicon, logo, timezone };
}
