/**
 * Color por categoría de servicio (Citas). PURO: sin DOM ni base.
 *
 * Una categoría («Corte», «Barba»…) tiene un color `#RRGGBB` y un modo de pintura. De ese color salen,
 * con contraste WCAG garantizado, todos los derivados que usa la agenda: fondo suave, barra lateral,
 * texto sobre suave y texto sobre sólido. El ESTADO de la cita (agendada, realizada, no asistió…) se
 * pinta aparte y nunca pisa al color de la categoría.
 */

/** Presets curados del selector (el primero es la tinta del sistema). */
export const CATEGORY_COLOR_PRESETS = ["#111111", "#1D4ED8", "#047857", "#B45309", "#6D28D9", "#BE185D", "#475569"] as const;

/** Sin categoría o categoría sin color: un gris pizarra neutro. */
export const NEUTRAL_CATEGORY_COLOR = "#475569";

export const CATEGORY_COLOR_MODES = ["auto", "solid", "soft"] as const;
export type CategoryColorMode = (typeof CATEGORY_COLOR_MODES)[number];
export const DEFAULT_CATEGORY_COLOR_MODE: CategoryColorMode = "soft";

const INK = "#111111";
const WHITE = "#FFFFFF";
/** Contraste mínimo WCAG AA para texto pequeño. */
export const MIN_TEXT_CONTRAST = 4.5;

type Rgb = { r: number; g: number; b: number };

/** `#RGB` o `#RRGGBB` (con o sin `#`, sin distinguir mayúsculas) → canales 0–255; `null` si no es válido. */
export function parseHex(input: unknown): Rgb | null {
  if (typeof input !== "string") return null;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

const toHex = ({ r, g, b }: Rgb): string =>
  "#" +
  [r, g, b]
    .map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();

/** Hex válido → `#RRGGBB` en mayúsculas; si no, `null`. */
export function normalizeHex(input: unknown): string | null {
  const rgb = parseHex(input);
  return rgb ? toHex(rgb) : null;
}

/** Luminancia relativa WCAG (sRGB linealizado), 0 = negro, 1 = blanco. */
export function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex) ?? parseHex(NEUTRAL_CATEGORY_COLOR)!;
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

/** Razón de contraste WCAG entre dos colores (1–21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Mezcla `a` con `b`: `t` = 0 deja `a`, 1 deja `b`. */
function mix(a: string, b: string, t: number): string {
  const x = parseHex(a)!;
  const y = parseHex(b)!;
  return toHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
}

/** Texto `#111111` o `#FFFFFF`: el de mayor contraste sobre `hex` (inválido → se trata como el neutro). */
export function getAccessibleTextColor(hex: string): string {
  const base = normalizeHex(hex) ?? NEUTRAL_CATEGORY_COLOR;
  return contrastRatio(base, INK) >= contrastRatio(base, WHITE) ? INK : WHITE;
}

/** Oscurece `hex` hacia negro, de a poco, hasta lograr `min` de contraste contra `against`; sin lograrlo, tinta. */
function darkenUntil(hex: string, against: string, min: number): string {
  for (let t = 0; t <= 1.0001; t += 0.05) {
    const c = mix(hex, "#000000", t);
    if (contrastRatio(c, against) >= min) return c;
  }
  return INK;
}

export type CategoryTheme = {
  /** El color elegido, normalizado. */
  colorHex: string;
  mode: CategoryColorMode;
  /** Fondo suave de los bloques (~14 % del color sobre blanco). */
  bgSoft: string;
  /** Borde fino del bloque suave (~40 % del color sobre blanco). */
  borderSoft: string;
  /** Barra lateral y bordes: el color, oscurecido solo si es tan claro que no se vería sobre blanco (≥ 3:1). */
  borderAccent: string;
  /** Texto sobre el color sólido. */
  textOnSolid: string;
  /** Texto sobre `bgSoft`: el color oscurecido hasta 4.5:1, o tinta. */
  textOnSoft: string;
  /** El modo `auto` ya resuelto: `solid` o `soft`. */
  resolvedMode: "solid" | "soft";
};

/** Todos los derivados de un color de categoría. Un color inválido o ausente cae al neutro. */
export function categoryTheme(hex: string | null | undefined, mode: CategoryColorMode = DEFAULT_CATEGORY_COLOR_MODE): CategoryTheme {
  const colorHex = normalizeHex(hex) ?? NEUTRAL_CATEGORY_COLOR;
  const bgSoft = mix(WHITE, colorHex, 0.14);
  // Un amarillo o un blanco no se ven como barra sobre blanco: se oscurecen hasta 3:1.
  const borderAccent = darkenUntil(colorHex, WHITE, 3);
  // `auto`: los colores oscuros y medios van sólidos con texto blanco; los claros, suaves (nunca texto blanco sobre claro).
  const resolvedMode = mode === "auto" ? (relativeLuminance(colorHex) < 0.18 ? "solid" : "soft") : mode;
  return {
    colorHex,
    mode,
    bgSoft,
    borderSoft: mix(WHITE, colorHex, 0.4),
    borderAccent,
    textOnSolid: getAccessibleTextColor(colorHex),
    textOnSoft: darkenUntil(colorHex, bgSoft, MIN_TEXT_CONTRAST),
    resolvedMode,
  };
}

/** Lo que una cita trae para decidir su color. */
export type ThemedAppointment = {
  /** Color de la categoría de su servicio (null = sin categoría o sin color). */
  categoryColor?: { hex: string; mode: CategoryColorMode } | null;
  /** Reservado: color por especialista (aún sin activar). */
  staffColor?: string | null;
};

/**
 * De dónde sale el color de una cita. Hoy se usa `category`; `specialist` queda listo para cambiar a color
 * por profesional sin tocar los componentes (que solo piden el tema).
 */
export function resolveAppointmentTheme(
  appointment: ThemedAppointment,
  opts: { mode: "category" | "specialist" } = { mode: "category" }
): CategoryTheme {
  if (opts.mode === "specialist") return categoryTheme(appointment.staffColor ?? null);
  const c = appointment.categoryColor;
  return categoryTheme(c?.hex ?? null, c?.mode ?? DEFAULT_CATEGORY_COLOR_MODE);
}

/** Clave estable para unir una categoría escrita a mano: sin mayúsculas ni espacios de más. */
export function categoryKey(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Estilo en línea de un bloque de cita (los colores del usuario no existen como clases de Tailwind). */
export type CategoryBlockStyle = {
  backgroundColor: string;
  color: string;
  borderColor: string;
  borderLeftColor: string;
  borderLeftWidth: number;
  borderStyle: "solid";
};

/**
 * Bloque de la vista «Por equipo»: suave = fondo tenue + barra lateral de 4 px del color + texto oscuro;
 * sólido = el color lleno con su texto legible (la barra se oscurece para seguir viéndose).
 */
export function categoryBlockStyle(theme: CategoryTheme): CategoryBlockStyle {
  if (theme.resolvedMode === "solid") {
    return {
      backgroundColor: theme.colorHex,
      color: theme.textOnSolid,
      borderColor: theme.colorHex,
      borderLeftColor: mix(theme.colorHex, "#000000", 0.35),
      borderLeftWidth: 4,
      borderStyle: "solid",
    };
  }
  return {
    backgroundColor: theme.bgSoft,
    color: theme.textOnSoft,
    borderColor: theme.borderSoft,
    borderLeftColor: theme.borderAccent,
    borderLeftWidth: 4,
    borderStyle: "solid",
  };
}
