import { z } from "zod";
import { anonimizarTexto } from "./anonimizar";
import { esTipoBloque, renderCalificacion, renderContexto, renderObjeciones, traeDatosNuevos } from "./bloques";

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

export const TIPOS_PROPUESTA = [
  "kb_qa",
  "tono",
  "saludo",
  "regla_escalado",
  "regla_agenda",
  "instrucciones",
  "calificacion",
  "objeciones",
  "contexto",
] as const;
export type TipoPropuesta = (typeof TIPOS_PROPUESTA)[number];

/**
 * Tipos que se pueden aplicar con un clic (y revertir); el resto es texto revisable.
 * `instrucciones` reemplaza `agent_profile.instructions`; `calificacion`/`objeciones`/`contexto` ponen un bloque con
 * título fijo dentro de esas mismas instrucciones (ver `bloques.ts`).
 */
export const PROPUESTAS_APLICABLES: readonly TipoPropuesta[] = ["kb_qa", "tono", "saludo", "instrucciones", "calificacion", "objeciones", "contexto"];

export const LIMITES_PROPUESTA = {
  tono: 500,
  saludo: 1000,
  pregunta: 500,
  respuesta: 4000,
  regla: 1500,
  /** Instrucciones completas propuestas (el perfil admite 8000; el resto del texto actual no se pierde). */
  instrucciones: 6000,
  /** Bloque de preguntas / objeciones / contexto que se pone dentro de las instrucciones. */
  bloque: 1500,
} as const;

const lista = (n: number, largo: number) => z.array(z.unknown()).max(n).optional().transform((xs) => (xs ?? []).filter((x): x is string => typeof x === "string").map((x) => x.trim().slice(0, largo)).filter(Boolean));

const ObjecionCruda = z.object({ objecion: corto(160), respuesta: corto(400) });

const PropuestaCruda = z.object({
  tipo: z.enum(TIPOS_PROPUESTA),
  titulo: corto(120).min(1),
  motivo: corto(600).catch("").default(""),
  conversaciones: z.number().int().min(0).catch(0).default(0),
  pregunta: corto(LIMITES_PROPUESTA.pregunta).optional(),
  respuesta: corto(LIMITES_PROPUESTA.respuesta).optional(),
  texto: z.string().trim().max(LIMITES_PROPUESTA.instrucciones).optional(),
  preguntas: lista(8, 200),
  objeciones: z.array(z.unknown()).max(6).optional().catch([]),
  recordar: lista(8, 200),
  noRepreguntar: lista(8, 200),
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
  /** El texto que se aplicaría: el borrador completo (`instrucciones`) o el cuerpo del bloque. */
  texto?: string;
  /** Las listas con las que se armó `texto` (solo en los tipos estructurados). */
  preguntas?: string[];
  objeciones?: { objecion: string; respuesta: string }[];
  recordar?: string[];
  noRepreguntar?: string[];
  /** Solo `instrucciones`: las instrucciones vigentes cuando se redactó el borrador (para comparar y detectar cambios). */
  base?: string;
};

export type ContextoNormalizacion = { instrucciones?: string | null };

/** Lo que se guarda en `conversation_analysis_proposal.payload`. */
export function payloadDePropuesta(p: Propuesta): Record<string, unknown> {
  if (p.tipo === "kb_qa") return { pregunta: p.pregunta, respuesta: p.respuesta };
  const out: Record<string, unknown> = { texto: p.texto };
  if (p.preguntas) out.preguntas = p.preguntas;
  if (p.objeciones) out.objeciones = p.objeciones;
  if (p.recordar) out.recordar = p.recordar;
  if (p.noRepreguntar) out.noRepreguntar = p.noRepreguntar;
  if (p.base !== undefined) out.base = p.base;
  return out;
}

/**
 * Valida y limpia las propuestas que el modelo devolvió: descarta las mal formadas (una P/R sin respuesta, un tono
 * vacío o pasado de largo, una lista vacía), acota la evidencia al total analizado, anonimiza otra vez y quita
 * duplicados por título. Máximo 10.
 *
 * Las `instrucciones` no se anonimizan (el negocio puede tener su teléfono o su enlace ahí): se rechazan si traen
 * correos, enlaces o números que las instrucciones actuales no tenían, si no cambian nada o si son tan cortas
 * que sustituirían todo por casi nada. Los tipos estructurados arman su `texto` en el código, no el modelo.
 */
export function normalizarPropuestas(crudas: unknown[], analizadas: number, ctx: ContextoNormalizacion = {}): Propuesta[] {
  const out: Propuesta[] = [];
  const vistos = new Set<string>();
  const limpiar = (s: string | undefined) => (s === undefined ? undefined : anonimizarTexto(s).replace(/[<>{}`]/g, "").trim());
  const base = (ctx.instrucciones ?? "").trim();
  let hayInstrucciones = false;
  for (const cruda of crudas) {
    const p = PropuestaCruda.safeParse(cruda);
    if (!p.success) continue;
    const v = p.data;
    const titulo = limpiar(v.titulo) ?? "";
    if (!titulo || vistos.has(titulo.toLowerCase())) continue;
    const comun = {
      tipo: v.tipo,
      titulo,
      motivo: limpiar(v.motivo) ?? "",
      conversaciones: Math.min(v.conversaciones, analizadas),
    };
    if (v.tipo === "kb_qa") {
      const pregunta = limpiar(v.pregunta);
      const respuesta = limpiar(v.respuesta);
      if (!pregunta || !respuesta) continue;
      out.push({ ...comun, pregunta, respuesta });
    } else if (v.tipo === "instrucciones") {
      // Una sola propuesta de instrucciones por informe: dos borradores completos se pisarían.
      if (hayInstrucciones || base.length > LIMITES_PROPUESTA.instrucciones) continue;
      const texto = (v.texto ?? "").replace(/[<>`]/g, "").replace(/\r\n/g, "\n").trim();
      if (!texto || texto.length > LIMITES_PROPUESTA.instrucciones) continue;
      if (texto === base) continue;
      if (base && texto.length < base.length * 0.3) continue;
      if (traeDatosNuevos(texto, base)) continue;
      hayInstrucciones = true;
      out.push({ ...comun, texto, base });
    } else if (esTipoBloque(v.tipo)) {
      let cuerpo = "";
      let extra: Partial<Propuesta> = {};
      if (v.tipo === "calificacion") {
        const preguntas = v.preguntas.map((x) => limpiar(x) ?? "").filter(Boolean);
        if (preguntas.length === 0) continue;
        cuerpo = renderCalificacion(preguntas);
        extra = { preguntas };
      } else if (v.tipo === "objeciones") {
        const items: { objecion: string; respuesta: string }[] = [];
        for (const o of v.objeciones ?? []) {
          const r = ObjecionCruda.safeParse(o);
          if (!r.success) continue;
          const objecion = limpiar(r.data.objecion) ?? "";
          const respuesta = limpiar(r.data.respuesta) ?? "";
          if (objecion && respuesta) items.push({ objecion, respuesta });
        }
        if (items.length === 0) continue;
        cuerpo = renderObjeciones(items);
        extra = { objeciones: items };
      } else {
        const recordar = v.recordar.map((x) => limpiar(x) ?? "").filter(Boolean);
        const noRepreguntar = v.noRepreguntar.map((x) => limpiar(x) ?? "").filter(Boolean);
        if (recordar.length === 0 && noRepreguntar.length === 0) continue;
        cuerpo = renderContexto(recordar, noRepreguntar);
        extra = { recordar, noRepreguntar };
      }
      if (!cuerpo || cuerpo.length > LIMITES_PROPUESTA.bloque) continue;
      out.push({ ...comun, texto: cuerpo, ...extra });
    } else {
      const texto = limpiar(v.texto);
      if (!texto) continue;
      const tope = v.tipo === "tono" ? LIMITES_PROPUESTA.tono : v.tipo === "saludo" ? LIMITES_PROPUESTA.saludo : LIMITES_PROPUESTA.regla;
      if (texto.length > tope) continue;
      out.push({ ...comun, texto });
    }
    vistos.add(titulo.toLowerCase());
    if (out.length >= 10) break;
  }
  return out;
}
