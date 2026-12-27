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
