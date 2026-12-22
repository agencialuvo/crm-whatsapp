import type { MensajeAnalizable } from "@/lib/conversation-analysis/compactar";
import type { ParametrosAnalisis } from "@/lib/conversation-analysis/parametros";
import { cargarMensajes, listarCandidatas, type SeleccionCandidatas } from "./seleccion";

/**
 * Análisis de conversaciones — la capa de «FUENTE DE CHATS»: de dónde salen las conversaciones que se analizan. El
 * corredor y la estimación solo hablan con esta interfaz, así que sumar una fuente no toca el muestreo, los prompts
 * ni las propuestas. Cada fuente DEBE excluir los números ignorados antes de entregar candidatas (Paso 1) y respetar
 * los parámetros (Paso 2). Ninguna guarda texto de chats.
 *
 *  - `base`: las conversaciones del CRM (por defecto).
 *  - `exportacion`: chats exportados de WhatsApp y subidos por el dueño; viven en memoria lo que dura la corrida.
 */

export type TipoFuente = "base" | "exportacion";

export type DatosConversacion = { mensajes: MensajeAnalizable[]; nombres: string[] };

export interface FuenteChats {
  readonly tipo: TipoFuente;
  /** Candidatas de la ventana, SIN las ignoradas (cuenta cuántas descartó). */
  listar(ahora: Date, params: ParametrosAnalisis): Promise<SeleccionCandidatas>;
  /** Los mensajes más recientes de UNA conversación (o `null` si ya no se puede analizar, p. ej. quedó ignorada). */
  cargar(conversationId: string, maxMensajes: number): Promise<DatosConversacion | null>;
}

/** La fuente por defecto: las conversaciones de la organización en la base. */
export function fuenteBase(organizationId: string): FuenteChats {
  return {
    tipo: "base",
    listar: (ahora, params) => listarCandidatas(organizationId, ahora, params.ventanaDias),
    cargar: (id, max) => cargarMensajes(organizationId, id, max),
  };
}
