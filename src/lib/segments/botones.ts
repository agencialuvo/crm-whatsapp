import { z } from "zod";

/**
 * Segmentos — los 2 botones de respuesta rápida de la plantilla de seguimiento («Sí, agendar» / «No por ahora») y cómo
 * se lee lo que tocó la persona. PURO: sin base de datos ni red.
 *
 * La plantilla con botones se crea y se aprueba en Meta (producción); aquí solo se sabe leerla, enviarla con los
 * `payload` correctos y reconocer la respuesta. Un botón de plantilla llega por el webhook como `type: "button"` con
 * `button.payload` (lo que mandamos al enviar) y `button.text` (el rótulo); si la plantilla se envió sin payload, el
 * payload es el rótulo. Por eso se reconoce por el id Y, de respaldo, por el rótulo.
 */

export const RESPUESTAS_BOTON = ["si", "no"] as const;
export type RespuestaBoton = (typeof RESPUESTAS_BOTON)[number];

/** Los `payload` que enviamos en cada botón de seguimiento. */
export const BOTON_ID = { si: "seg_si", no: "seg_no" } as const satisfies Record<RespuestaBoton, string>;

/** Los rótulos recomendados al crear la plantilla en Meta (≤ 20 caracteres cada uno). */
export const BOTON_ROTULO = { si: "Sí, agendar", no: "No por ahora" } as const satisfies Record<RespuestaBoton, string>;

export const RESPUESTA_TEXTO: Record<RespuestaBoton, string> = {
  si: "Sí, agendar",
  no: "No por ahora",
};

/** Días tras el envío en que un botón tocado cuenta como respuesta a esa campaña. */
export const VENTANA_RESPUESTA_DIAS = 14;
/** Días en que quien dijo «No por ahora» no recibe otra campaña (no se le insiste en ese ciclo). */
export const SILENCIO_TRAS_NO_DIAS = 30;

/** Sin acentos, minúsculas y sin signos: «¡Sí, agendar!» → «si agendar». */
export function normalizarRotulo(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const ROTULOS_SI = new Set(["si agendar", "si quiero agendar", "agendar"]);
const ROTULOS_NO = new Set(["no por ahora", "ahora no", "por ahora no"]);

/**
 * ¿Qué botón tocó? Solo cuenta lo que VINO de un botón (`buttonId` presente): un «sí» tecleado no es una respuesta a
 * la plantilla (eso lo lee el agente). Primero el id exacto; si el id no es el nuestro (plantilla enviada sin payload,
 * donde el payload es el rótulo), el rótulo.
 */
export function respuestaDeBoton(input: { buttonId?: string | null; text?: string | null }): RespuestaBoton | null {
  const id = typeof input.buttonId === "string" ? input.buttonId.trim() : "";
  if (!id) return null;
  const idN = id.toLowerCase();
  if (idN === BOTON_ID.si) return "si";
  if (idN === BOTON_ID.no) return "no";
  for (const candidato of [id, input.text ?? ""]) {
    const r = normalizarRotulo(candidato);
    if (ROTULOS_SI.has(r)) return "si";
    if (ROTULOS_NO.has(r)) return "no";
  }
  return null;
}

/* ─── La plantilla con botones: lo que dice Meta y lo que enviamos ─── */

/** Límite del rótulo de un botón de seguimiento (el de Meta para respuesta rápida es 25; aquí 20 para que quepa en el teléfono). */
export const ROTULO_SEGUIMIENTO_MAX = 20;
/** Límite de Meta para el texto de cualquier botón de respuesta rápida. */
export const ROTULO_BOTON_MAX = 25;

/**
 * Deja el rótulo de forma segura: sin saltos de línea ni caracteres de control, espacios colapsados y sin bordes.
 * Es idempotente (normalizar dos veces da lo mismo).
 */
export function normalizarEtiqueta(texto: string): string {
  return texto
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Un botón de respuesta rápida de la plantilla. `text` es lo que VE la persona (personalizable); `purpose` es el
 * propósito interno FIJO del botón de seguimiento (`si` → `seg_si`, `no` → `seg_no`) y NO depende del texto: es lo que
 * decide el payload, el enrutamiento, el freno de 30 días y la medición. Sin `purpose` (plantillas anteriores o
 * botones comunes) el propósito se deduce del rótulo por defecto.
 */
export const botonPlantillaSchema = z
  .object({
    text: z.string().transform(normalizarEtiqueta).pipe(z.string().min(1).max(ROTULO_BOTON_MAX)),
    purpose: z.enum(RESPUESTAS_BOTON).optional(),
  })
  .strict();
export const botonesPlantillaSchema = z.array(botonPlantillaSchema).max(10);
export type BotonPlantilla = z.infer<typeof botonPlantillaSchema>;

/** El propósito de un botón: el guardado, o (plantillas anteriores) el que sale de su rótulo por defecto. */
export function propositoDeBoton(boton: BotonPlantilla): RespuestaBoton | null {
  if (boton.purpose) return boton.purpose;
  return respuestaDeBoton({ buttonId: boton.text, text: boton.text });
}

/** Reglas al crear: hasta 3, sin rótulos repetidos, y los de seguimiento ≤ 20 caracteres y un solo botón por propósito. */
export function validarBotones(botones: readonly BotonPlantilla[]): string | null {
  if (botones.length > 3) return "Los botones de respuesta rápida son hasta 3";
  const rotulos = new Set(botones.map((b) => normalizarRotulo(b.text)));
  if (rotulos.size !== botones.length) return "Hay dos botones con el mismo texto";
  const propositos = new Set<RespuestaBoton>();
  for (const b of botones) {
    if (!b.purpose) continue;
    if (b.text.length > ROTULO_SEGUIMIENTO_MAX) {
      return `El texto de un botón de seguimiento tiene máximo ${ROTULO_SEGUIMIENTO_MAX} caracteres`;
    }
    if (propositos.has(b.purpose)) return "Hay dos botones con el mismo propósito";
    propositos.add(b.purpose);
  }
  return null;
}

/**
 * Meta solo devuelve el texto de cada botón. Al sincronizar, el propósito se recupera del botón guardado con el MISMO
 * texto (Meta no permite cambiarlo en una plantilla creada); sin coincidencia queda sin propósito guardado y se deduce
 * del rótulo por defecto.
 */
export function conservarPropositos(remotos: readonly BotonPlantilla[], locales: readonly BotonPlantilla[]): BotonPlantilla[] {
  return remotos.map((r) => {
    if (r.purpose) return r;
    const local = locales.find((l) => l.purpose && normalizarRotulo(l.text) === normalizarRotulo(r.text));
    return local?.purpose ? { text: r.text, purpose: local.purpose } : r;
  });
}

/** ¿Los dos listados dicen lo mismo (texto y propósito, en orden)? */
export function botonesIguales(a: readonly BotonPlantilla[], b: readonly BotonPlantilla[]): boolean {
  return a.length === b.length && a.every((x, i) => x.text === b[i]!.text && (x.purpose ?? null) === (b[i]!.purpose ?? null));
}

/**
 * Los botones de RESPUESTA RÁPIDA de una plantilla de Meta, en orden (el `index` de cada uno es su posición entre los
 * botones del componente). Ignora los de URL, teléfono, código, etc. Tolerante: sin botones o forma rara → [].
 */
export function botonesDeComponentes(components: unknown): BotonPlantilla[] {
  if (!Array.isArray(components)) return [];
  const comp = components.find((c) => c && typeof c === "object" && String((c as { type?: unknown }).type ?? "").toUpperCase() === "BUTTONS") as
    | { buttons?: unknown }
    | undefined;
  if (!comp || !Array.isArray(comp.buttons)) return [];
  const out: BotonPlantilla[] = [];
  for (const b of comp.buttons) {
    const x = b as { type?: unknown; text?: unknown };
    if (String(x?.type ?? "").toUpperCase() !== "QUICK_REPLY") continue;
    const text = typeof x.text === "string" ? normalizarEtiqueta(x.text).slice(0, ROTULO_BOTON_MAX) : "";
    if (text) out.push({ text });
  }
  return out;
}

/** El `payload` que se manda con un botón: el id de su propósito (aunque el texto sea otro) o, si no tiene, su rótulo (como hace Meta). */
export function payloadDeBoton(boton: BotonPlantilla): string {
  const p = propositoDeBoton(boton);
  return p ? BOTON_ID[p] : boton.text.trim().slice(0, 256);
}

/** Los `components` de botón para enviar la plantilla (Graph: `sub_type: quick_reply` con su `payload`). */
export function componentesDeBotones(botones: readonly BotonPlantilla[]): {
  type: "button";
  sub_type: "quick_reply";
  index: string;
  parameters: { type: "payload"; payload: string }[];
}[] {
  return botones.map((b, i) => ({
    type: "button" as const,
    sub_type: "quick_reply" as const,
    index: String(i),
    parameters: [{ type: "payload" as const, payload: payloadDeBoton(b) }],
  }));
}

/** ¿La plantilla trae los dos botones de seguimiento? (Para avisarlo al crear la campaña; no bloquea.) */
export function tieneBotonesDeSeguimiento(botones: readonly BotonPlantilla[] | null | undefined): boolean {
  const rs = new Set((botones ?? []).map(propositoDeBoton));
  return rs.has("si") && rs.has("no");
}

/* ─── Medición ─── */

export type EmbudoCampanaDto = {
  /** La foto al crear la campaña. */
  audiencia: { coinciden: number; listos: number; excluidos: number };
  /** A quién NO se le escribió y por qué (al crear y al enviar), con el texto de negocio. */
  omitidos: { motivo: string; texto: string; cantidad: number }[];
  encolados: number;
  /** A quienes se les escribió (enviados + convertidos). */
  enviados: number;
  /** De los enviados: cuántos tienen confirmación de entrega / de lectura de Meta. */
  entregados: number;
  leidos: number;
  fallidos: number;
  respuestas: { si: number; no: number; sinRespuesta: number };
  conversion: {
    /** Agendaron una cita DESPUÉS del envío (hasta 30 días). */
    agendaron: number;
    /** Pagaron en Caja DESPUÉS del envío (hasta 30 días). */
    pagaron: number;
    /** De los que tocaron «Sí, agendar», cuántos agendaron. */
    agendaronTrasSi: number;
  };
};

/** Porcentaje entero, sin pasarse de 100 ni dividir por cero. */
export function porcentaje(parte: number, total: number): number {
  if (total <= 0 || parte <= 0) return 0;
  return Math.min(100, Math.round((parte / total) * 100));
}
