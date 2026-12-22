/**
 * Análisis de conversaciones reales (spec 049) — constantes y topes. Lo que SÍ elige quien configura (chats, mensajes por
 * chat, ventana, estratos) vive en `parametros.ts`, siempre acotado por estos topes. Puros: los comparten el muestreo,
 * el servidor y las pruebas.
 */

/** Cuánto hacia atrás se miran las conversaciones. */
export const ANALISIS_VENTANA_DIAS = 90;
/** Tope DURO de conversaciones por corrida (una llamada del modelo cada una): ninguna opción lo pasa. */
export const ANALISIS_MAX_CONVERSACIONES = 50;
/** Con menos conversaciones analizadas no hay patrón que valga: la corrida termina sin informe. */
export const ANALISIS_MIN_CONVERSACIONES = 5;
/** Candidatas que se traen de la base antes de estratificar (las más recientes). */
export const ANALISIS_MAX_CANDIDATAS = 2000;
/** Un mensaje se recorta a esto antes de salir al proveedor. */
export const ANALISIS_MAX_CHARS_MENSAJE = 300;
/** Presupuesto de un hilo (~2.500 tokens). */
export const ANALISIS_MAX_CHARS_HILO = 7500;
/** Llamadas al modelo en paralelo. */
export const ANALISIS_CONCURRENCIA = 3;
/** Una corrida que pasa de aquí se da por perdida. */
export const ANALISIS_TIMEOUT_MS = 15 * 60_000;
/** Cuánto vive una corrida (informe y propuestas) antes de borrarse. */
export const ANALISIS_RETENCION_DIAS = 90;
/** Corridas por organización en 24 h. */
export const ANALISIS_MAX_CORRIDAS_POR_DIA = 3;
/** Tope de tokens de salida: de cada conversación y del informe final. */
export const ANALISIS_MAX_TOKENS_MAPA = 700;
export const ANALISIS_MAX_TOKENS_INFORME = 6000;
/** Un silencio de esta duración tras un mensaje nuestro cuenta como abandono. */
export const ANALISIS_ABANDONO_HORAS = 24;
/** Desde cuántos mensajes una conversación «larga» sin resultado interesa. */
export const ANALISIS_LARGA_MENSAJES = 20;
/** Los 4 estratos del muestreo. */
export const ESTRATOS = ["cita", "traspaso", "abandono", "larga"] as const;
export type Estrato = (typeof ESTRATOS)[number];
