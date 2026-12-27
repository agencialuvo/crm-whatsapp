/**
 * Datos legales del negocio que publica esta instancia. NO se inventan: cada valor sale de una variable de
 * entorno (`LEGAL_*`) y, si falta, la página muestra un marcador visible `[COMPLETAR: …]` para que nadie
 * publique un texto con datos falsos. Son datos públicos (van en la política), no secretos.
 */
type EnvLike = Record<string, string | undefined>;

export const LEGAL_FIELDS = [
  { key: "LEGAL_RAZON_SOCIAL", label: "razón social" },
  { key: "LEGAL_RUC", label: "RUC / NIF" },
  { key: "LEGAL_DOMICILIO", label: "domicilio legal" },
  { key: "LEGAL_CORREO", label: "correo legal / de privacidad" },
  { key: "LEGAL_PAIS", label: "país y ley aplicable" },
  { key: "LEGAL_RETENCION", label: "plazo de conservación de los datos" },
] as const;

export type LegalKey = (typeof LEGAL_FIELDS)[number]["key"];

export const PLACEHOLDER_PREFIX = "[COMPLETAR:";

/** El valor configurado o el marcador `[COMPLETAR: etiqueta]`. */
export function legalValue(key: LegalKey, env: EnvLike = process.env): string {
  const v = env[key]?.trim();
  if (v) return v;
  const label = LEGAL_FIELDS.find((f) => f.key === key)?.label ?? key;
  return `${PLACEHOLDER_PREFIX} ${label}]`;
}

export function isPlaceholder(value: string): boolean {
  return value.startsWith(PLACEHOLDER_PREFIX);
}

/** Claves `LEGAL_*` que aún no se llenaron. */
export function missingLegalKeys(env: EnvLike = process.env): LegalKey[] {
  return LEGAL_FIELDS.filter((f) => !env[f.key]?.trim()).map((f) => f.key);
}

export const LEGAL_PATHS = ["/privacidad", "/terminos", "/eliminacion-de-datos"] as const;
export type LegalPath = (typeof LEGAL_PATHS)[number];

/** Cómo se llama cada página en el dominio principal (sistemalia.com), distinto de la ruta de la app. */
export const LEGAL_REMOTE_PATHS: Record<LegalPath, string> = {
  "/privacidad": "/politica-de-privacidad",
  "/terminos": "/condiciones-del-servicio",
  "/eliminacion-de-datos": "/eliminacion-de-datos-de-usuario",
};

/**
 * Si `LEGAL_BASE_URL` apunta al dominio principal (p. ej. `https://sistemalia.com`), las páginas legales de la app
 * redirigen allí: una sola versión de cada texto. Solo http/https, sin usuario ni contraseña; si no es válida o no
 * está, `null` y la app muestra su versión base.
 */
export function legalRedirectUrl(path: LegalPath, env: EnvLike = process.env): string | null {
  const raw = env.LEGAL_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    return `${u.origin}${LEGAL_REMOTE_PATHS[path]}`;
  } catch {
    return null;
  }
}
