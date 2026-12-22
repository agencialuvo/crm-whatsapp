import type { LineaDiff } from "@/lib/conversation-analysis/bloques";
import type { ParametrosAnalisis } from "@/lib/conversation-analysis/parametros";
import type { EstadoPropuesta } from "@/lib/conversation-analysis/ui";

/** Tipos y textos compartidos del panel «Analizar conversaciones» (lo que devuelven las rutas `/api/analisis-conversaciones/**`). */

export type Estimacion = {
  fuente: "base" | "exportacion";
  /** Solo exportación: contadores (nunca texto de chats). */
  detalleFuente?: { chatsSubidos?: number; excluidasPorUsuario?: number; sinNumeroVerificable?: number; fueraDeVentana?: number };
  excluidasIgnoradas: number;
  parametros: ParametrosAnalisis;
  ventanaDias: number;
  maxConversaciones: number;
  mensajesPorChat: number;
  minConversaciones: number;
  disponibles: Record<string, number>;
  seleccionadas: number;
  porEstrato: Record<string, number>;
  suficiente: boolean;
  tokensEstimados: { entrada: number; salida: number };
  topeTokens: { entrada: number; salida: number };
  exportacion?: {
    archivosLeidos: number;
    chatsLeidos: number;
    omitidosPorTope: number;
    rechazos: { archivo: string; motivo: string }[];
  };
};

export type RunResumen = {
  id: string;
  status: "running" | "done" | "failed";
  selected: number;
  analyzed: number;
  skipped: number;
  error: string | null;
  startedAt: string;
};

export type Agregado = {
  analizadas: number;
  porEstrato: Record<string, number>;
  resultados: Record<string, number>;
  fricciones: { tipo: string; conversaciones: number; ejemplos: string[] }[];
  estilo: { saludos: string[]; despedidas: string[]; muletillas: { texto: string; veces: number }[] };
  cierre: { conCita: number; medianaMensajesHastaHorario: number | null; datosPedidos: { dato: string; veces: number }[] };
};

export type Informe = {
  agregado: Agregado;
  estilo: { resumen: string; tratamiento: string; frasesTipo: string[] };
  cierre: { resumen: string; patron: string[]; diferenciasConIa: string[] };
  redaccionFallida: boolean;
};

export type TipoPropuesta =
  | "kb_qa"
  | "tono"
  | "saludo"
  | "regla_escalado"
  | "regla_agenda"
  | "instrucciones"
  | "calificacion"
  | "objeciones"
  | "contexto";

/** Texto actual vs. propuesto (o antes/después, si ya se aplicó) que arma el servidor. */
export type Comparacion = {
  actual: string | null;
  propuesto: string;
  diff: LineaDiff[];
  baseCambio?: boolean;
  revertible?: boolean;
};

export type Propuesta = {
  id: string;
  kind: TipoPropuesta;
  title: string;
  reason: string;
  evidenceCount: number;
  payload: { pregunta?: string; respuesta?: string; texto?: string };
  status: EstadoPropuesta;
  decidedAt?: string | null;
  revertedAt?: string | null;
  comparacion: Comparacion | null;
};

export type StrataRun = {
  excluidasIgnoradas?: number;
  fuente?: "base" | "exportacion";
  detalleFuente?: Estimacion["detalleFuente"];
};

export type RunDetalle = RunResumen & {
  report: Informe | null;
  tokensIn: number;
  tokensOut: number;
  strata?: StrataRun | null;
};

export const TIPOS: Record<TipoPropuesta, string> = {
  kb_qa: "Pregunta frecuente",
  tono: "Tono",
  saludo: "Saludo",
  regla_escalado: "Regla de escalado (sugerencia)",
  regla_agenda: "Regla de agenda (sugerencia)",
  instrucciones: "Instrucciones del agente",
  calificacion: "Preguntas de calificación",
  objeciones: "Manejo de objeciones",
  contexto: "Manejo del contexto",
};

export const FRICCIONES: Record<string, string> = {
  precio: "Precio",
  disponibilidad: "Disponibilidad",
  pregunta_sin_respuesta: "Pregunta sin respuesta",
  espera_larga: "Espera larga",
  objecion: "Objeción",
  dato_faltante: "Dato que faltaba",
  otro: "Otro",
};

export const ERRORES: Record<string, string> = {
  pocas_conversaciones: "No hay suficientes conversaciones reales con atención del equipo para encontrar patrones.",
  ia_no_configurada: "El proveedor de IA no está configurado o dejó de responder.",
  interrumpida: "El análisis se interrumpió (el servidor se reinició). Lánzalo de nuevo.",
  tiempo_agotado: "El análisis tardó demasiado y se canceló. Lánzalo de nuevo.",
  fuente_no_disponible: "Los archivos exportados ya no estaban en memoria (el servidor se reinició). Súbelos de nuevo.",
  error_interno: "El análisis falló. Inténtalo de nuevo.",
};

export const MSG_API: Record<string, string> = {
  ia_no_configurada: "Configura tu proveedor de IA en Ajustes → IA.",
  en_curso: "Ya hay un análisis en curso.",
  limite_diario: "Llegaste al máximo de análisis de las últimas 24 horas.",
  confirmacion_requerida: "Confirma el aviso de privacidad para continuar.",
  ya_decidida: "Esta propuesta ya se decidió.",
  kb_limit: "Tu base de conocimiento llegó a su límite.",
  no_aplicable: "Esta propuesta es solo una sugerencia.",
  invalido: "El texto está vacío o es demasiado largo.",
  cambio_posterior: "Ese valor cambió después de aplicar la propuesta, así que no se revierte solo. Revísalo en Ajustes → Agente.",
  no_revertible: "Esta propuesta no se puede revertir (se aplicó antes de guardar versiones o ya no está aplicada).",
  subida_demasiado_grande: "La subida pesa demasiado: exporta los chats SIN multimedia.",
  archivo_demasiado_grande: "Un archivo pesa demasiado: exporta el chat SIN multimedia.",
  sin_archivos: "Elige al menos un archivo .txt o .zip.",
  demasiados_archivos: "Son demasiados archivos en una sola subida.",
};

export async function leerError(res: Response): Promise<string> {
  const j = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  return MSG_API[j?.error?.code ?? ""] ?? j?.error?.message ?? "No se pudo completar la acción";
}

export const fmtFecha = (iso: string) => new Date(iso).toLocaleString("es", { dateStyle: "medium", timeStyle: "short", hourCycle: "h12" });
