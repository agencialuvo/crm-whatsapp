import { z } from "zod";
import { anonimizarTexto } from "./anonimizar";

/**
 * Análisis de conversaciones — contratos Zod de lo que devuelve el modelo (Map por conversación, Reduce del informe)
 * y de lo que se guarda. Todo lo que el modelo escribe se trata como texto de un tercero: se acota y se anonimiza
 * otra vez al normalizar.
 */

const corto = (n: number) => z.string().trim().max(n);

export const TIPOS_FRICCION = [
  "precio",
  "disponibilidad",
  "pregunta_sin_respuesta",
  "espera_larga",
  "objecion",
  "dato_faltante",
  "otro",
] as const;
export type TipoFriccion = (typeof TIPOS_FRICCION)[number];

export const RESULTADOS = ["cita_agendada", "sin_respuesta_cliente", "traspasado", "resuelto_sin_cita", "otro"] as const;

/** Lo que el modelo extrae de UNA conversación. Tolerante: un campo ausente toma su valor neutro. */
export const MapaConversacion = z.object({
  intencion: corto(120).catch("").default(""),
  resultado: z.enum(RESULTADOS).catch("otro").default("otro"),
  fricciones: z
    .array(
      z.object({
        tipo: z.enum(TIPOS_FRICCION).catch("otro"),
        detalle: corto(200).catch(""),
      })
    )
    .max(5)
    .catch([])
    .default([]),
  estilo: z
    .object({
      tratamiento: z.enum(["tu", "usted", "mixto", "no_claro"]).catch("no_claro").default("no_claro"),
      emojis: z.enum(["ninguno", "pocos", "muchos"]).catch("ninguno").default("ninguno"),
      largo: z.enum(["corto", "medio", "largo"]).catch("medio").default("medio"),
      saludo: corto(120).catch("").default(""),
      despedida: corto(120).catch("").default(""),
      muletillas: z.array(corto(30)).max(5).catch([]).default([]),
    })
    .catch({ tratamiento: "no_claro", emojis: "ninguno", largo: "medio", saludo: "", despedida: "", muletillas: [] })
    .default({ tratamiento: "no_claro", emojis: "ninguno", largo: "medio", saludo: "", despedida: "", muletillas: [] }),
  cierre: z
    .object({
      mensajesHastaHorario: z.number().int().min(0).max(500).nullable().catch(null).default(null),
      ofreceHorarios: z.enum(["concretos", "abierta", "ninguno", "no_aplica"]).catch("no_aplica").default("no_aplica"),
      datosPedidos: z.array(corto(40)).max(6).catch([]).default([]),
      confirmacion: corto(160).catch("").default(""),
    })
    .catch({ mensajesHastaHorario: null, ofreceHorarios: "no_aplica", datosPedidos: [], confirmacion: "" })
    .default({ mensajesHastaHorario: null, ofreceHorarios: "no_aplica", datosPedidos: [], confirmacion: "" }),
});
export type MapaConversacionType = z.infer<typeof MapaConversacion>;

export const TIPOS_PROPUESTA = ["kb_qa", "tono", "saludo", "regla_escalado", "regla_agenda"] as const;
export type TipoPropuesta = (typeof TIPOS_PROPUESTA)[number];

/** Tipos que se pueden aplicar con un clic; el resto es texto revisable. */
export const PROPUESTAS_APLICABLES: readonly TipoPropuesta[] = ["kb_qa", "tono", "saludo"];

export const LIMITES_PROPUESTA = { tono: 500, saludo: 1000, pregunta: 500, respuesta: 4000, regla: 1500 } as const;

const PropuestaCruda = z.object({
  tipo: z.enum(TIPOS_PROPUESTA),
  titulo: corto(120).min(1),
  motivo: corto(600).catch("").default(""),
  conversaciones: z.number().int().min(0).catch(0).default(0),
  pregunta: corto(LIMITES_PROPUESTA.pregunta).optional(),
  respuesta: corto(LIMITES_PROPUESTA.respuesta).optional(),
  texto: z.string().trim().max(LIMITES_PROPUESTA.regla).optional(),
});

/** Lo que el modelo redacta en el Reduce: solo estilo, cierre y propuestas (las fricciones y los conteos son del código). */
export const InformeModelo = z.object({
  estilo: z.object({
    resumen: corto(800).catch("").default(""),
    tratamiento: corto(60).catch("").default(""),
    frasesTipo: z.array(corto(160)).max(6).catch([]).default([]),
  }),
  cierre: z.object({
    resumen: corto(800).catch("").default(""),
    patron: z.array(corto(200)).max(8).catch([]).default([]),
    diferenciasConIa: z.array(corto(240)).max(5).catch([]).default([]),
  }),
  propuestas: z.array(z.unknown()).max(15).catch([]).default([]),
});
export type InformeModeloType = z.infer<typeof InformeModelo>;

export type Propuesta = {
  tipo: TipoPropuesta;
  titulo: string;
  motivo: string;
  /** En cuántas de las analizadas se apoya (acotado al total analizado). */
  conversaciones: number;
  pregunta?: string;
  respuesta?: string;
  texto?: string;
};

/**
 * Valida y limpia las propuestas que el modelo devolvió: descarta las mal formadas (una P/R sin respuesta, un tono
 * vacío o pasado de largo), acota la evidencia al total analizado, anonimiza otra vez y quita duplicados por título.
 * Máximo 10.
 */
export function normalizarPropuestas(crudas: unknown[], analizadas: number): Propuesta[] {
  const out: Propuesta[] = [];
  const vistos = new Set<string>();
  const limpiar = (s: string | undefined) => (s === undefined ? undefined : anonimizarTexto(s).replace(/[<>{}`]/g, "").trim());
  for (const cruda of crudas) {
    const p = PropuestaCruda.safeParse(cruda);
    if (!p.success) continue;
    const v = p.data;
    const titulo = limpiar(v.titulo) ?? "";
    if (!titulo || vistos.has(titulo.toLowerCase())) continue;
    const base = {
      tipo: v.tipo,
      titulo,
      motivo: limpiar(v.motivo) ?? "",
      conversaciones: Math.min(v.conversaciones, analizadas),
    };
    if (v.tipo === "kb_qa") {
      const pregunta = limpiar(v.pregunta);
      const respuesta = limpiar(v.respuesta);
      if (!pregunta || !respuesta) continue;
      out.push({ ...base, pregunta, respuesta });
    } else {
      const texto = limpiar(v.texto);
      if (!texto) continue;
      const tope = v.tipo === "tono" ? LIMITES_PROPUESTA.tono : v.tipo === "saludo" ? LIMITES_PROPUESTA.saludo : LIMITES_PROPUESTA.regla;
      if (texto.length > tope) continue;
      out.push({ ...base, texto });
    }
    vistos.add(titulo.toLowerCase());
    if (out.length >= 10) break;
  }
  return out;
}
