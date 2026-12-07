/**
 * 049 — Si esta instancia tiene el análisis de conversaciones reales o no (patrón ADR-001: apagado por defecto).
 *
 * El análisis manda texto ANONIMIZADO de chats de clientes al proveedor de IA, así que no existe para nadie hasta que
 * quien opera la instancia lo enciende con `ANALISIS_CONVERSACIONES=on`: sin ella, la pantalla y las rutas responden
 * 404 y el Laboratorio no lo menciona. La migración se aplica siempre (tablas vacías, inertes).
 */
const ON_VALUES = new Set(["on", "1", "true", "si", "sí", "yes"]);

export function parseAnalysisFlag(raw: string | undefined): boolean {
  return ON_VALUES.has((raw ?? "").trim().toLowerCase());
}

export function analysisEnabled(): boolean {
  return parseAnalysisFlag(process.env.ANALISIS_CONVERSACIONES);
}

/** 404 y no 403 a propósito: apagado, ese endpoint no existe en esta instancia. */
export function analysisDisabledResponse(): Response {
  return new Response(null, { status: 404 });
}
