import { z } from "zod";

/**
 * Segmentos (Paso 1, solo lectura) — los filtros que elige quien administra y su lenguaje de negocio.
 * PURO: sin base de datos ni red. Los comparten la pantalla, la ruta y la consulta del servidor.
 */

/** «Ya es cliente»: pagó en Caja (venta ligada a su contacto) o tiene una cita realizada. */
export const CLIENTE_VALORES = ["cualquiera", "si", "no"] as const;
export type FiltroCliente = (typeof CLIENTE_VALORES)[number];

/**
 * Estado de agendamiento. «No agendó» = sin citas agendadas, realizadas, no-show ni pendientes de pago (sin citas o
 * solo canceladas). «No llegó» = tuvo una cita en la que no se presentó y nunca asistió a otra.
 */
export const AGENDA_VALORES = ["cualquiera", "no_agendo", "con_cita", "asistio", "no_llego"] as const;
export type FiltroAgenda = (typeof AGENDA_VALORES)[number];

export const ORIGEN_VALORES = ["cualquiera", "anuncio", "sin_anuncio"] as const;
export type FiltroOrigen = (typeof ORIGEN_VALORES)[number];

/** `plantilla`: se puede escribir fuera de las 24 h con una plantilla aprobada. `libre`: solo dentro de la ventana. */
export const MODO_VALORES = ["plantilla", "libre"] as const;
export type ModoEnvio = (typeof MODO_VALORES)[number];

export const CONSULTA_MAX_DIAS = 365;

const idOpcional = z.string().trim().min(1).max(200).optional();

export const filtrosSchema = z
  .object({
    cliente: z.enum(CLIENTE_VALORES).default("cualquiera"),
    agenda: z.enum(AGENDA_VALORES).default("cualquiera"),
    /** Solo contactos cuya última consulta (último mensaje suyo) fue hace al menos N días. 0 = sin mínimo. */
    consultaHaceDias: z.number().int().min(0).max(CONSULTA_MAX_DIAS).default(0),
    origen: z.enum(ORIGEN_VALORES).default("cualquiera"),
    /** El id del anuncio (`source_id` de Meta). Implica «viene de un anuncio». */
    anuncioId: idOpcional,
    /** El id de la campaña de Meta. Implica «viene de un anuncio». */
    campanaId: idOpcional,
    /** Servicio u oferta que ya recibió (ventas o citas realizadas). */
    servicioRealizadoId: idOpcional,
    /** Servicio u oferta por el que preguntó o de cuyo anuncio llegó, sin importar si lo agendó. */
    servicioInteresId: idOpcional,
    modo: z.enum(MODO_VALORES).default("plantilla"),
  })
  .strict();

export type Filtros = z.infer<typeof filtrosSchema>;

export const FILTROS_VACIOS: Filtros = filtrosSchema.parse({});

/* ─── Motivos de exclusión ─── */

export const MOTIVOS = ["ignored", "opted_out", "test_only", "unreachable", "no_consent", "outside_window", "duplicate"] as const;
export type MotivoExclusion = (typeof MOTIVOS)[number];

/** Las palabras que ve la persona (sin jerga: nada de `bsuid`, `is_test` ni `opted_out`). */
export const MOTIVO_TEXTO: Record<MotivoExclusion, { titulo: string; detalle: string }> = {
  ignored: {
    titulo: "Número en tu lista de ignorados",
    detalle: "Lo pediste: el sistema no le escribe a estos números.",
  },
  opted_out: {
    titulo: "Pidió no recibir mensajes",
    detalle: "Se dio de baja (o lo hizo otro registro de la misma persona). No se le escribe.",
  },
  test_only: {
    titulo: "Solo existe en las pruebas",
    detalle: "Su único chat es del Laboratorio: nunca recibe mensajes reales.",
  },
  unreachable: {
    titulo: "Sin forma de escribirle",
    detalle: "No tiene teléfono ni un chat de WhatsApp al que enviar.",
  },
  no_consent: {
    titulo: "Sin permiso para promociones",
    detalle: "Esta campaña exige que la persona haya aceptado recibir mensajes de WhatsApp y no hay registro de que lo hizo.",
  },
  outside_window: {
    titulo: "Fuera de las 24 horas",
    detalle: "No te escribió en las últimas 24 h (o aún no hay chat). Solo se le puede escribir con una plantilla aprobada.",
  },
  duplicate: {
    titulo: "Repetido (misma persona)",
    detalle: "Está registrado más de una vez, por teléfono y por identidad de WhatsApp. Se contacta una sola vez.",
  },
};

/** Cómo llegaría el mensaje a un contacto listo. */
export const VIAS = ["ventana", "plantilla", "abre_chat"] as const;
export type ViaEnvio = (typeof VIAS)[number];

export const VIA_TEXTO: Record<ViaEnvio, string> = {
  ventana: "Escribió en las últimas 24 h: se le puede escribir libremente",
  plantilla: "Hace más de 24 h que no escribe: solo con plantilla aprobada",
  abre_chat: "Sin chat todavía: se le abre con plantilla aprobada",
};

/* ─── Lo que se muestra de cada filtro ─── */

export const CLIENTE_OPCIONES = [
  { value: "cualquiera", label: "Cliente o no" },
  { value: "si", label: "Ya es cliente" },
  { value: "no", label: "Aún no es cliente" },
] as const;

export const AGENDA_OPCIONES = [
  { value: "cualquiera", label: "Cualquier estado" },
  { value: "no_agendo", label: "No agendó" },
  { value: "con_cita", label: "Tiene una cita pendiente" },
  { value: "asistio", label: "Asistió a una cita" },
  { value: "no_llego", label: "No llegó a su cita" },
] as const;

export const ORIGEN_OPCIONES = [
  { value: "cualquiera", label: "Cualquier origen" },
  { value: "anuncio", label: "Vino de un anuncio" },
  { value: "sin_anuncio", label: "No vino de un anuncio" },
] as const;

export const MODO_OPCIONES = [
  { value: "plantilla", label: "Con plantilla aprobada (llega a todos)" },
  { value: "libre", label: "Mensaje libre (solo quien escribió hace menos de 24 h)" },
] as const;

/** ¿Hay algún filtro puesto (sin contar la forma de envío)? */
export function filtrosActivos(f: Filtros): number {
  let n = 0;
  if (f.cliente !== "cualquiera") n++;
  if (f.agenda !== "cualquiera") n++;
  if (f.consultaHaceDias > 0) n++;
  if (f.origen !== "cualquiera") n++;
  if (f.anuncioId) n++;
  if (f.campanaId) n++;
  if (f.servicioRealizadoId) n++;
  if (f.servicioInteresId) n++;
  return n;
}

/**
 * Un anuncio o campaña elegidos obligan a «viene de un anuncio»; si además piden «no vino de un anuncio» se
 * contradicen y no puede haber nadie. Devuelve el origen que de verdad se aplica y si el pedido es imposible.
 */
export function origenEfectivo(f: Pick<Filtros, "origen" | "anuncioId" | "campanaId">): { origen: FiltroOrigen; imposible: boolean } {
  const pideAnuncio = !!f.anuncioId || !!f.campanaId;
  if (pideAnuncio && f.origen === "sin_anuncio") return { origen: "sin_anuncio", imposible: true };
  return { origen: pideAnuncio ? "anuncio" : f.origen, imposible: false };
}

/* ─── La vista previa ─── */

/** Qué parte de la lista se muestra: todos, solo los listos, solo los excluidos o un motivo concreto. */
export const VER_VALORES = ["todos", "listos", "excluidos", ...MOTIVOS] as const;
export type Ver = (typeof VER_VALORES)[number];

export const POR_PAGINA_MAX = 100;
export const POR_PAGINA_DEFECTO = 25;

export const vistaPreviaSchema = z
  .object({
    filtros: filtrosSchema.default({}),
    ver: z.enum(VER_VALORES).default("todos"),
    pagina: z.number().int().min(1).max(100_000).default(1),
    porPagina: z.number().int().min(1).max(POR_PAGINA_MAX).default(POR_PAGINA_DEFECTO),
    /** Paso 3: ver el efecto de exigir el permiso de WhatsApp (promociones): quien no lo tiene queda fuera. */
    exigirConsentimiento: z.boolean().default(false),
  })
  .strict();

export type VistaPreviaInput = z.infer<typeof vistaPreviaSchema>;

/* ─── DTOs (lo que viaja de la ruta a la pantalla) ─── */

export type ContactoVistaDto = {
  id: string;
  nombre: string;
  telefono: string | null;
  estado: "listo" | "excluido";
  via: ViaEnvio | null;
  motivo: MotivoExclusion | null;
  esCliente: boolean;
  /** Nombre del anuncio (o titular) del que llegó; `null` = no vino de un anuncio. */
  origen: string | null;
  /** Último mensaje del cliente (ISO). */
  ultimaConsulta: string | null;
  ultimaCita: { fecha: string; estado: string } | null;
  /** Lo que compró en su última venta. */
  comprado: string | null;
  /** Servicios u ofertas por los que preguntó o de cuyo anuncio llegó. */
  interes: string | null;
};

export type VistaPreviaDto = {
  generadoEn: string;
  modo: ModoEnvio;
  /** Se analizaron solo los primeros `limiteAnalisis` contactos: los números son parciales. */
  truncado: boolean;
  limiteAnalisis: number;
  totales: { coinciden: number; listos: number; excluidos: number };
  listos: { enVentana: number; soloPlantilla: number; abreChat: number };
  excluidos: Record<MotivoExclusion, number>;
  lista: { items: ContactoVistaDto[]; total: number; pagina: number; porPagina: number };
};

export type OpcionesSegmentosDto = {
  servicios: { id: string; nombre: string; tipo: "servicio" | "oferta" }[];
  anuncios: { id: string; nombre: string; contactos: number; campanaId: string | null }[];
  campanas: { id: string; nombre: string; contactos: number }[];
};
