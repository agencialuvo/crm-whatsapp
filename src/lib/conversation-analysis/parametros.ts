import { z } from "zod";
import {
  ANALISIS_MAX_CHARS_HILO,
  ANALISIS_MAX_CONVERSACIONES,
  ANALISIS_MAX_TOKENS_INFORME,
  ANALISIS_MAX_TOKENS_MAPA,
  ESTRATOS,
  type Estrato,
} from "./config";

/**
 * Análisis de conversaciones — LOS PARÁMETROS QUE ELIGE QUIEN CONFIGURA, con topes duros. PURO: el servidor valida
 * con este mismo esquema la estimación (query) y el lanzamiento (body), y el corredor vuelve a leerlo de `run.params`,
 * así que lo que se estima es exactamente lo que se corre. Fuera de opciones/rango → 422; nada se «acerca» solo.
 */

/** Conversaciones por corrida. El mayor (50) es `ANALISIS_MAX_CONVERSACIONES`. */
export const OPCIONES_CHATS = [10, 15, 20, 30, 40, 50] as const;
/** Mensajes por conversación (los MÁS RECIENTES). */
export const OPCIONES_MENSAJES = [30, 50, 80, 120] as const;
/** Ventana en días hacia atrás. */
export const VENTANA_MIN_DIAS = 30;
export const VENTANA_MAX_DIAS = 180;

export const CHATS_DEFECTO = 40;
export const MENSAJES_DEFECTO = 120;
export const VENTANA_DEFECTO_DIAS = 90;

/** ~tokens de un mensaje recortado (300 caracteres máx.), de media, para estimar. */
const TOKENS_POR_MENSAJE = 60;
/** Instrucciones y formato fijos de cada llamada del mapa. */
const TOKENS_BASE_MAPA = 500;
/** Presupuesto de un hilo en tokens (7500 caracteres ≈ 2500 tokens). */
const TOKENS_MAX_HILO = Math.round(ANALISIS_MAX_CHARS_HILO / 3);
/** Agregado + configuración actual (con las instrucciones completas, hasta ~2.500 tokens) + reglas del informe. */
const TOKENS_BASE_INFORME = 6000;

/** Tope de tokens de ENTRADA de una corrida: con las opciones máximas la cuenta cae justo por debajo. */
export const ANALISIS_TOPE_TOKENS_ENTRADA = ANALISIS_MAX_CONVERSACIONES * (TOKENS_MAX_HILO + TOKENS_BASE_MAPA) + TOKENS_BASE_INFORME;
/** Tope de tokens de SALIDA de una corrida. */
export const ANALISIS_TOPE_TOKENS_SALIDA = ANALISIS_MAX_CONVERSACIONES * ANALISIS_MAX_TOKENS_MAPA + ANALISIS_MAX_TOKENS_INFORME;

export type ParametrosAnalisis = {
  chats: number;
  mensajesPorChat: number;
  ventanaDias: number;
  estratos: Estrato[];
};

export const PARAMETROS_DEFECTO: ParametrosAnalisis = {
  chats: CHATS_DEFECTO,
  mensajesPorChat: MENSAJES_DEFECTO,
  ventanaDias: VENTANA_DEFECTO_DIAS,
  estratos: [...ESTRATOS],
};

const opcion = (opciones: readonly number[], etiqueta: string) =>
  z.coerce
    .number({ invalid_type_error: `${etiqueta}: debe ser un número` })
    .refine((v) => opciones.includes(v), { message: `${etiqueta}: elige ${opciones.join(", ")}` });

/** Acepta `["cita","larga"]` o «cita,larga» (querystring). */
const listaDeEstratos = z.preprocess(
  (v) => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter(Boolean) : v),
  z
    .array(z.enum(ESTRATOS), { invalid_type_error: "estratos: lista inválida" })
    .min(1, "estratos: elige al menos uno")
    .max(ESTRATOS.length)
);

/** Estricto: una clave desconocida es un 422, no se ignora en silencio. Todo lo omitido toma el valor por defecto. */
export const parametrosAnalisisSchema = z
  .object({
    chats: opcion(OPCIONES_CHATS, "chats").optional(),
    mensajesPorChat: opcion(OPCIONES_MENSAJES, "mensajesPorChat").optional(),
    ventanaDias: z.coerce
      .number({ invalid_type_error: "ventanaDias: debe ser un número" })
      .int("ventanaDias: debe ser un entero")
      .min(VENTANA_MIN_DIAS, `ventanaDias: mínimo ${VENTANA_MIN_DIAS}`)
      .max(VENTANA_MAX_DIAS, `ventanaDias: máximo ${VENTANA_MAX_DIAS}`)
      .optional(),
    estratos: listaDeEstratos.optional(),
  })
  .strict();

export type EntradaParametros = z.input<typeof parametrosAnalisisSchema>;

/** Completa con los valores por defecto (sin repetir estratos). */
export function completarParametros(p: z.output<typeof parametrosAnalisisSchema> = {}): ParametrosAnalisis {
  const pedidos = p.estratos ? ESTRATOS.filter((e) => p.estratos!.includes(e)) : [...ESTRATOS];
  return {
    chats: Math.min(p.chats ?? CHATS_DEFECTO, ANALISIS_MAX_CONVERSACIONES),
    mensajesPorChat: p.mensajesPorChat ?? MENSAJES_DEFECTO,
    ventanaDias: p.ventanaDias ?? VENTANA_DEFECTO_DIAS,
    estratos: pedidos,
  };
}

/**
 * Lee lo guardado en `run.params` (corridas viejas traen otras claves o `{}`): lo inválido cae al valor por defecto
 * en vez de tumbar la corrida, y los topes se vuelven a aplicar.
 */
export function parametrosDeCorrida(guardado: unknown): ParametrosAnalisis {
  const crudo = guardado && typeof guardado === "object" ? (guardado as Record<string, unknown>) : {};
  const limpio: Record<string, unknown> = {};
  for (const k of ["chats", "mensajesPorChat", "ventanaDias", "estratos"] as const) {
    if (crudo[k] === undefined) continue;
    const un = parametrosAnalisisSchema.safeParse({ [k]: crudo[k] });
    if (un.success) limpio[k] = crudo[k];
  }
  return completarParametros(parametrosAnalisisSchema.parse(limpio));
}

/** Los parámetros de una querystring (`?chats=20&estratos=cita,larga`). */
export function entradaDeQuery(q: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of q.entries()) out[k] = v;
  return out;
}

/** Orden de magnitud de los tokens de una corrida con estos parámetros (tampoco pasa de los topes). */
export function estimarTokens(chats: number, mensajesPorChat: number): { entrada: number; salida: number } {
  const porChat = Math.min(TOKENS_MAX_HILO, mensajesPorChat * TOKENS_POR_MENSAJE) + TOKENS_BASE_MAPA;
  return {
    entrada: chats * porChat + TOKENS_BASE_INFORME,
    salida: chats * ANALISIS_MAX_TOKENS_MAPA + ANALISIS_MAX_TOKENS_INFORME,
  };
}
