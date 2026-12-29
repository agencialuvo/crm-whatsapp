import { z } from "zod";
import { filtrosSchema, type Filtros, type MotivoExclusion } from "@/lib/segments/filtros";

/**
 * Segmentos (Paso 3) — reglas PURAS de las campañas a un segmento: estados, transiciones, ritmo, consentimiento y cómo
 * se lee el resultado de un envío. Sin base de datos ni red: las prueba la suite y las usan el servicio y la pantalla.
 */

/* ─── Estados ─── */

export const ESTADOS_CAMPANA = ["borrador", "programada", "en_curso", "pausada", "cancelada", "completada"] as const;
export type EstadoCampana = (typeof ESTADOS_CAMPANA)[number];

export const ESTADO_CAMPANA_TEXTO: Record<EstadoCampana, string> = {
  borrador: "Borrador",
  programada: "Programada",
  en_curso: "En curso",
  pausada: "Pausada",
  cancelada: "Cancelada",
  completada: "Completada",
};

export const ESTADOS_DESTINATARIO = ["pendiente", "encolado", "enviado", "omitido", "fallido", "convertido"] as const;
export type EstadoDestinatario = (typeof ESTADOS_DESTINATARIO)[number];

export const ESTADO_DESTINATARIO_TEXTO: Record<EstadoDestinatario, string> = {
  pendiente: "Por enviar",
  encolado: "En cola",
  enviado: "Enviado",
  omitido: "No se le escribió",
  fallido: "Falló",
  convertido: "Agendó o compró",
};

export const PROPOSITOS = ["seguimiento", "promocion"] as const;
export type Proposito = (typeof PROPOSITOS)[number];

export const PROPOSITO_TEXTO: Record<Proposito, { titulo: string; detalle: string }> = {
  seguimiento: {
    titulo: "Seguimiento",
    detalle: "Retomar la conversación con quien ya tiene relación con el negocio (consultó un servicio, dejó de venir…).",
  },
  promocion: {
    titulo: "Promoción",
    detalle: "Una oferta abierta. Solo se le escribe a quien aceptó recibir mensajes de WhatsApp.",
  },
};

/** ¿Esta campaña exige el permiso de WhatsApp de cada contacto? Una promoción siempre; un seguimiento, si el negocio lo pide. */
export function exigeConsentimiento(proposito: Proposito, exigirSiempre: boolean): boolean {
  return proposito === "promocion" || exigirSiempre;
}

/* ─── Ritmo y topes ─── */

export const LIMITES_CAMPANA = {
  maxDestinatarios: { min: 1, max: 5000, defecto: 500 },
  lote: { min: 1, max: 50, defecto: 10 },
  intervaloSegundos: { min: 60, max: 4 * 3600, defecto: 300 },
  nombre: { min: 1, max: 80 },
  /** Enfriamiento entre campañas, en días. 0 = sin enfriamiento (no se recomienda: cuida la salud del número). */
  enfriamientoDias: { min: 0, max: 90, defecto: 7 },
} as const;

/** Días por defecto en que un contacto que ya recibió otra campaña no recibe esta (evita saturar a la misma persona). */
export const ENFRIAMIENTO_DIAS = LIMITES_CAMPANA.enfriamientoDias.defecto;
/** Días tras el envío en que agendar o comprar cuenta como que la campaña funcionó. */
export const VENTANA_CONVERSION_DIAS = 30;
/** Intentos de encolar a un destinatario antes de darlo por fallido. */
export const MAX_INTENTOS_ENCOLAR = 3;
/** Autopausa: con al menos esta cantidad de envíos resueltos y esta proporción de fallos, la campaña se detiene sola. */
export const AUTOPAUSA = { minResueltos: 10, proporcionFallos: 0.5 } as const;

export const crearCampanaSchema = z
  .object({
    nombre: z.string().trim().min(LIMITES_CAMPANA.nombre.min).max(LIMITES_CAMPANA.nombre.max),
    flujoId: z.string().trim().min(1).max(64),
    filtros: filtrosSchema.default({}),
    proposito: z.enum(PROPOSITOS).default("seguimiento"),
    /** Exigir el permiso de WhatsApp aunque sea un seguimiento. */
    exigirConsentimiento: z.boolean().default(false),
    maxDestinatarios: z
      .number()
      .int()
      .min(LIMITES_CAMPANA.maxDestinatarios.min)
      .max(LIMITES_CAMPANA.maxDestinatarios.max)
      .default(LIMITES_CAMPANA.maxDestinatarios.defecto),
    loteTamano: z.number().int().min(LIMITES_CAMPANA.lote.min).max(LIMITES_CAMPANA.lote.max).default(LIMITES_CAMPANA.lote.defecto),
    intervaloSegundos: z
      .number()
      .int()
      .min(LIMITES_CAMPANA.intervaloSegundos.min)
      .max(LIMITES_CAMPANA.intervaloSegundos.max)
      .default(LIMITES_CAMPANA.intervaloSegundos.defecto),
    /** Días sin escribirle a quien ya recibió otra campaña (la última en cola, enviada o convertida). */
    enfriamientoDias: z
      .number()
      .int()
      .min(LIMITES_CAMPANA.enfriamientoDias.min)
      .max(LIMITES_CAMPANA.enfriamientoDias.max)
      .default(LIMITES_CAMPANA.enfriamientoDias.defecto),
    /** Instante (ISO) en que debe empezar; sin él, al lanzarla. */
    programadaPara: z.string().datetime().nullish(),
  })
  .strict();
export type CrearCampanaInput = z.infer<typeof crearCampanaSchema>;

export const ACCIONES_CAMPANA = ["lanzar", "pausar", "reanudar", "cancelar"] as const;
export type AccionCampana = (typeof ACCIONES_CAMPANA)[number];
export const accionCampanaSchema = z.object({ accion: z.enum(ACCIONES_CAMPANA) }).strict();

/** Qué estado sigue a una acción, o `null` si no se puede hacer desde el estado actual. */
export function siguienteEstado(actual: EstadoCampana, accion: AccionCampana, opts: { programada?: boolean } = {}): EstadoCampana | null {
  switch (accion) {
    case "lanzar":
      return actual === "borrador" ? (opts.programada ? "programada" : "en_curso") : null;
    case "pausar":
      return actual === "en_curso" || actual === "programada" ? "pausada" : null;
    case "reanudar":
      return actual === "pausada" ? "en_curso" : null;
    case "cancelar":
      return actual === "borrador" || actual === "programada" || actual === "en_curso" || actual === "pausada" ? "cancelada" : null;
  }
}

/** ¿La campaña está viva (el barrido la mira)? */
export const estaViva = (e: EstadoCampana): boolean => e === "en_curso" || e === "programada";
/** ¿Terminó (no admite más acciones)? */
export const estaTerminada = (e: EstadoCampana): boolean => e === "cancelada" || e === "completada";

/** ¿Toca un lote? Sin fecha de próximo lote, toca ya. */
export function loteVencido(proximo: Date | null, ahora: Date): boolean {
  return proximo === null || proximo.getTime() <= ahora.getTime();
}

export const siguienteLote = (ahora: Date, intervaloSegundos: number): Date => new Date(ahora.getTime() + intervaloSegundos * 1000);

/** Cuánto tardaría en terminar con ese ritmo (para decírselo a la persona antes de lanzar). */
export function duracionEstimadaMin(pendientes: number, loteTamano: number, intervaloSegundos: number): number {
  if (pendientes <= 0) return 0;
  const lotes = Math.ceil(pendientes / Math.max(1, loteTamano));
  return Math.ceil(((lotes - 1) * intervaloSegundos) / 60);
}

/** ¿Hay que pausar sola la campaña por tantos fallos? */
export function debePausarPorFallos(c: { enviados: number; fallidos: number }): boolean {
  const resueltos = c.enviados + c.fallidos;
  return resueltos >= AUTOPAUSA.minResueltos && c.fallidos / resueltos >= AUTOPAUSA.proporcionFallos;
}

/* ─── Reacción a los límites y la calidad de Meta (Paso 4) ─── */

/**
 * Lo que Meta dijo en la última hora a esta campaña, por código. `rafagaReciente` = los 130429 de los últimos
 * `REACCION_META.frenoMin` minutos (el resto de campos cuenta la ventana entera).
 */
export type SenalesMeta = { c131049: number; c131048: number; c130429: number; rafagaReciente: number };

export const senalesVacias = (): SenalesMeta => ({ c131049: 0, c131048: 0, c130429: 0, rafagaReciente: 0 });

export const REACCION_META = {
  /** Cuánto atrás se mira para contar señales (y cuánto conviene esperar antes de reanudar tras una pausa). */
  ventanaMin: 60,
  /** 130429 (demasiados mensajes por segundo): con uno reciente se espera este tiempo antes del próximo lote. */
  frenoMin: 10,
  /** 131049 (Meta limita el marketing a un usuario): pasa con cada persona; con tantos en la ventana se pausa. */
  pausaLimiteMarketing: 3,
  /** 130429 repetido pese a frenar: el ritmo de la campaña no le sirve a Meta; se pausa. */
  pausaRafaga: 5,
  /** 131048 (límite de spam del número): afecta al número entero, así que basta uno. */
  pausaSpam: 1,
} as const;

export type ReaccionMeta =
  | { accion: "seguir" }
  | { accion: "frenar"; codigo: 130429; minutos: number }
  | { accion: "pausar"; codigo: 131048 | 131049 | 130429 };

/** Qué hace la campaña con lo que Meta respondió. Pura; lo más grave gana. */
export function reaccionAMeta(s: SenalesMeta, intervaloSegundos: number): ReaccionMeta {
  if (s.c131048 >= REACCION_META.pausaSpam) return { accion: "pausar", codigo: 131048 };
  if (s.c130429 >= REACCION_META.pausaRafaga) return { accion: "pausar", codigo: 130429 };
  if (s.c131049 >= REACCION_META.pausaLimiteMarketing) return { accion: "pausar", codigo: 131049 };
  if (s.rafagaReciente >= 1) {
    // Nunca más rápido que el ritmo elegido: frenar es esperar MÁS.
    return { accion: "frenar", codigo: 130429, minutos: Math.max(REACCION_META.frenoMin, Math.ceil(intervaloSegundos / 60)) };
  }
  return { accion: "seguir" };
}

/** El texto del aviso (campanita) cuando la campaña se pausa sola por Meta. */
export function textoPausaMeta(nombre: string, codigo: 131048 | 131049 | 130429): string {
  const espera = `Espera ${REACCION_META.ventanaMin} min antes de reanudarla (si no, volverá a pausarse)`;
  switch (codigo) {
    case 131048:
      return `La campaña «${nombre}» se pausó sola: Meta frenó tu número por límite de spam (131048). Revisa la calidad del número en el Administrador de WhatsApp y baja el ritmo. ${espera}.`;
    case 131049:
      return `La campaña «${nombre}» se pausó sola: Meta limitó los mensajes de marketing a varias personas (131049). Prefiere un seguimiento con plantilla de utilidad o escribe a menos gente. ${espera}.`;
    case 130429:
      return `La campaña «${nombre}» se pausó sola: Meta rechazó envíos por exceso de velocidad (130429) aun frenando el ritmo. Baja la tanda o alarga el intervalo. ${espera}.`;
  }
}

/* ─── Motivos por los que un destinatario no recibe el mensaje ─── */

/** Los motivos del segmento (Paso 1) más los que solo aparecen al enviar. */
export type MotivoOmision =
  | MotivoExclusion
  | "over_limit"
  | "recent_campaign"
  | "needs_template"
  | "meta_marketing_limit"
  | "rate_limit"
  | "no_credit"
  | "flow_inactive"
  | "campaign_cancelled"
  | "run_cancelled"
  | "no_longer_reachable"
  | "already_booked"
  | "already_client"
  | "wrote_again"
  | "declined_recently";

export const MOTIVO_OMISION_TEXTO: Record<MotivoOmision, string> = {
  ignored: "Su número está en tu lista de ignorados",
  opted_out: "Pidió no recibir mensajes",
  test_only: "Solo existe en las pruebas",
  unreachable: "Sin forma de escribirle",
  no_consent: "No aceptó recibir promociones por WhatsApp",
  outside_window: "Hace más de 24 h que no escribe",
  duplicate: "Repetido (misma persona)",
  over_limit: "Quedó fuera por el tope de la campaña",
  recent_campaign: "Ya recibió otra campaña hace pocos días",
  needs_template: "Sin chat solo se le puede abrir con una plantilla aprobada",
  meta_marketing_limit: "Meta no entregó el mensaje: limita los mensajes de marketing a esta persona (131049)",
  rate_limit: "Ya recibió muchos mensajes automáticos hoy",
  no_credit: "No había saldo de monedas para enviarle",
  flow_inactive: "El flujo se apagó antes de enviarle",
  campaign_cancelled: "La campaña se canceló antes de enviarle",
  run_cancelled: "El envío se canceló",
  no_longer_reachable: "Dejó de poder recibir mensajes antes del envío",
  already_booked: "Ya agendó una cita",
  already_client: "Ya es cliente",
  wrote_again: "Volvió a escribir hace poco",
  declined_recently: "Respondió «No por ahora» hace poco",
};

export const motivoOmisionTexto = (codigo: string | null): string =>
  codigo ? ((MOTIVO_OMISION_TEXTO as Record<string, string>)[codigo] ?? codigo) : "";

/**
 * Lee el resultado del PRIMER paso de un envío (la tarea de la cola con la llave de la campaña) y dice en qué estado
 * queda el destinatario. `null` = todavía no se resolvió (pendiente o en proceso).
 */
export function resultadoDeEnvio(tarea: {
  status: "pending" | "processing" | "completed" | "cancelled" | "failed";
  error: string | null;
}): { estado: "enviado" | "omitido" | "fallido"; motivo: string | null; detalle: string | null } | null {
  const error = (tarea.error ?? "").trim();
  switch (tarea.status) {
    case "pending":
    case "processing":
      return null;
    case "completed":
      return { estado: "enviado", motivo: null, detalle: null };
    case "failed":
      // 131049 es de ESA persona (Meta le limita el marketing), no un fallo nuestro: no cuenta para la autopausa por fallos.
      if (error.includes("(Meta 131049)")) return { estado: "omitido", motivo: "meta_marketing_limit", detalle: error.slice(0, 300) };
      return { estado: "fallido", motivo: "send_failed", detalle: error.slice(0, 300) || null };
    case "cancelled": {
      if (error.startsWith("skipped_opt_out")) return { estado: "omitido", motivo: "opted_out", detalle: null };
      if (error.startsWith("skipped_rate_limit")) return { estado: "omitido", motivo: "rate_limit", detalle: null };
      if (error.startsWith("skipped_no_credit")) return { estado: "omitido", motivo: "no_credit", detalle: null };
      if (error.startsWith("flow_inactive")) return { estado: "omitido", motivo: "flow_inactive", detalle: null };
      if (error.startsWith("campaign_")) return { estado: "omitido", motivo: "campaign_cancelled", detalle: null };
      return { estado: "omitido", motivo: "run_cancelled", detalle: error.slice(0, 300) || null };
    }
  }
}

/* ─── Filtros que se vuelven a mirar AL ENVIAR ─── */

/**
 * De los filtros guardados en la campaña, los que pueden dejar de cumplirse entre que se creó y sale el lote:
 * agendó, pagó o volvió a escribir. Lo que NO puede cambiar (el anuncio de origen, el servicio realizado) no se vuelve
 * a mirar. Pura.
 */
export type GuardasEnvio = {
  /** «No agendó»: ninguna cita agendada, realizada, no-show ni pendiente de pago (solo vale sin citas o canceladas). */
  sinCita: boolean;
  /** «Aún no es cliente»: ninguna venta en Caja ni cita realizada. */
  sinVenta: boolean;
  /** «Escribió hace N días o más»: si escribió de nuevo dentro de ese plazo, la conversación ya está abierta. */
  minimoDias: number;
};

export const SIN_GUARDAS: GuardasEnvio = { sinCita: false, sinVenta: false, minimoDias: 0 };

export function guardasDeFiltros(f: Pick<Filtros, "cliente" | "agenda" | "consultaHaceDias">): GuardasEnvio {
  return { sinCita: f.agenda === "no_agendo", sinVenta: f.cliente === "no", minimoDias: f.consultaHaceDias };
}

/** El primer filtro que ya no se cumple, o `null` si la persona sigue encajando. Pura sobre lo leído. */
export function filtroIncumplido(
  h: { yaAgendo?: boolean; esCliente?: boolean; ultimoEntrante: Date | null },
  g: GuardasEnvio,
  ahora: Date
): "already_client" | "already_booked" | "wrote_again" | null {
  if (g.sinVenta && h.esCliente) return "already_client";
  if (g.sinCita && h.yaAgendo) return "already_booked";
  if (g.minimoDias > 0 && h.ultimoEntrante && h.ultimoEntrante.getTime() > ahora.getTime() - g.minimoDias * 86_400_000) return "wrote_again";
  return null;
}

/* ─── DTOs ─── */

export type ContadoresCampana = Record<EstadoDestinatario, number> & { total: number };

export const contadoresVacios = (): ContadoresCampana => ({
  pendiente: 0,
  encolado: 0,
  enviado: 0,
  omitido: 0,
  fallido: 0,
  convertido: 0,
  total: 0,
});

/** `enviado` + `convertido`: a los dos se les escribió. */
export const totalEscritos = (c: ContadoresCampana): number => c.enviado + c.convertido;

export type CampanaDto = {
  id: string;
  nombre: string;
  estado: EstadoCampana;
  proposito: Proposito;
  exigeConsentimiento: boolean;
  flujoId: string | null;
  flujoNombre: string | null;
  filtros: z.infer<typeof filtrosSchema>;
  /** Foto de la audiencia al crearla. */
  audiencia: {
    coinciden: number;
    listos: number;
    excluidos: number;
    porMotivo: Partial<Record<MotivoExclusion, number>>;
    truncado: boolean;
  };
  maxDestinatarios: number;
  loteTamano: number;
  intervaloSegundos: number;
  /** Días sin escribirle a quien ya recibió otra campaña. */
  enfriamientoDias: number;
  programadaPara: string | null;
  proximoLoteEn: string | null;
  lanzadaEn: string | null;
  pausadaEn: string | null;
  motivoPausa: string | null;
  terminadaEn: string | null;
  creadaEn: string;
  contadores: ContadoresCampana;
};

export type DestinatarioDto = {
  contactId: string;
  nombre: string;
  telefono: string | null;
  estado: EstadoDestinatario;
  /** Texto de negocio del motivo (omitido o fallido). */
  motivo: string | null;
  via: string | null;
  enviadoEn: string | null;
};

export type DestinatariosPaginaDto = { items: DestinatarioDto[]; total: number; pagina: number; porPagina: number };

export const destinatariosQuerySchema = z
  .object({
    estado: z.enum([...ESTADOS_DESTINATARIO, "todos"]).default("todos"),
    pagina: z.coerce.number().int().min(1).max(100_000).default(1),
    porPagina: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
