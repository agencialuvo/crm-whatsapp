import { EXPORTACION_LIMITES } from "./exportacion";
import type { LineaDiff } from "./bloques";
import {
  OPCIONES_CHATS,
  OPCIONES_MENSAJES,
  VENTANA_MAX_DIAS,
  VENTANA_MIN_DIAS,
  type ParametrosAnalisis,
} from "./parametros";
import { ESTRATOS, type Estrato } from "./config";

/**
 * Análisis de conversaciones — lógica PURA del panel (sin React, sin red): validación de lo que se elige con los mismos
 * topes del servidor, la consulta de la estimación, la revisión de los archivos antes de subirlos y las reglas de
 * lo que se muestra de cada propuesta. Se prueba aparte para que el panel no repita reglas.
 */

export const ETIQUETA_ESTRATO: Record<Estrato, string> = {
  cita: "Terminaron en cita",
  traspaso: "Pasaron a una persona",
  abandono: "El cliente dejó de contestar",
  larga: "Largas sin resultado",
};

/** Estratos que un chat exportado SÍ puede tener (no trae citas ni traspasos). */
export const ESTRATOS_DE_EXPORTACION: readonly Estrato[] = ["abandono", "larga"];

/** Lo que la persona escribe: la ventana viene como texto (puede estar a medias). */
export type EntradaPanel = {
  chats: number;
  mensajesPorChat: number;
  ventanaDias: string;
  estratos: Estrato[];
};

export const ENTRADA_DEFECTO: EntradaPanel = { chats: 40, mensajesPorChat: 120, ventanaDias: "90", estratos: [...ESTRATOS] };

/** `null` si es válida; si no, el mensaje (los mismos topes que el servidor). */
export function errorDeEntrada(e: EntradaPanel): string | null {
  if (!(OPCIONES_CHATS as readonly number[]).includes(e.chats)) return `Chats: elige ${OPCIONES_CHATS.join(", ")}`;
  if (!(OPCIONES_MENSAJES as readonly number[]).includes(e.mensajesPorChat)) return `Mensajes por chat: elige ${OPCIONES_MENSAJES.join(", ")}`;
  const t = e.ventanaDias.trim();
  if (!/^\d+$/.test(t)) return `Ventana: escribe un número entero de días (${VENTANA_MIN_DIAS} a ${VENTANA_MAX_DIAS})`;
  const d = Number(t);
  if (d < VENTANA_MIN_DIAS || d > VENTANA_MAX_DIAS) return `Ventana: de ${VENTANA_MIN_DIAS} a ${VENTANA_MAX_DIAS} días`;
  if (e.estratos.length === 0) return "Elige al menos un tipo de conversación";
  return null;
}

/** Los parámetros listos para enviar (solo si `errorDeEntrada` dio `null`). */
export function parametrosDeEntrada(e: EntradaPanel): ParametrosAnalisis {
  return {
    chats: e.chats,
    mensajesPorChat: e.mensajesPorChat,
    ventanaDias: Number(e.ventanaDias.trim()),
    estratos: ESTRATOS.filter((s) => e.estratos.includes(s)),
  };
}

/** `?chats=20&mensajesPorChat=50&ventanaDias=60&estratos=cita,larga` para `GET /estimacion`. */
export function consultaDeParametros(p: ParametrosAnalisis): string {
  const q = new URLSearchParams();
  q.set("chats", String(p.chats));
  q.set("mensajesPorChat", String(p.mensajesPorChat));
  q.set("ventanaDias", String(p.ventanaDias));
  q.set("estratos", p.estratos.join(","));
  return q.toString();
}

export function formatearTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}k`;
}

/** 0–100 para la barra de consumo frente al tope. */
export function porcentajeDeTope(n: number, tope: number): number {
  if (tope <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((n / tope) * 100)));
}

export const MOTIVOS_RECHAZO: Record<string, string> = {
  vacio: "está vacío",
  demasiado_grande: "pesa demasiado",
  no_soportado: "formato no admitido (zip64, con contraseña o compresión rara)",
  corrupto: "está dañado",
  no_es_exportacion: "no parece un chat exportado de WhatsApp",
  zip_vacio: "el .zip no trae ningún chat (.txt)",
  zip_demasiadas_entradas: "el .zip trae demasiados archivos: exporta SIN multimedia",
  grupo: "es un grupo (solo se analizan chats de dos personas)",
  sin_dialogo: "no hay conversación entre cliente y equipo",
  equipo_no_encontrado: "no aparece el nombre del negocio; escríbelo en «Nombre del negocio en el chat»",
  rol_indeterminado: "no se sabe cuál es el cliente; escribe el nombre del negocio como sale en el chat",
};

export const MB = 1024 * 1024;

/** Revisa la selección ANTES de subirla (el servidor vuelve a validar todo). `null` si está bien. */
export function errorDeArchivos(archivos: { name: string; size: number }[]): string | null {
  const L = EXPORTACION_LIMITES;
  if (archivos.length === 0) return "Elige al menos un archivo .txt o .zip";
  if (archivos.length > L.maxArchivos) return `Máximo ${L.maxArchivos} archivos por subida`;
  let total = 0;
  for (const a of archivos) {
    const n = a.name.toLowerCase();
    const zip = n.endsWith(".zip");
    if (!zip && !n.endsWith(".txt")) return `«${a.name.slice(0, 60)}» no es .txt ni .zip`;
    if (a.size === 0) return `«${a.name.slice(0, 60)}» está vacío`;
    const tope = zip ? L.maxBytesZip : L.maxBytesTxt;
    if (a.size > tope) return `«${a.name.slice(0, 60)}» pesa más de ${tope / MB} MB; exporta el chat SIN multimedia`;
    total += a.size;
  }
  if (total > L.maxBytesTotal) return `La subida pesa más de ${L.maxBytesTotal / MB} MB en total`;
  return null;
}

/** Lo que identifica una estimación de exportación: si cambia algo, hay que volver a calcular antes de analizar. */
export function firmaDeExportacion(p: ParametrosAnalisis, archivos: { name: string; size: number; lastModified?: number }[], equipo: string, excluir: string[]): string {
  return JSON.stringify([
    p,
    archivos.map((a) => [a.name, a.size, a.lastModified ?? 0]),
    equipo.trim(),
    excluir,
  ]);
}

/** Nombres a dejar fuera: uno por línea, sin vacíos ni repetidos; acotado como el servidor (≤200 nombres de ≤200). */
export function parsearExcluidos(texto: string): string[] {
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const l of texto.split(/\r?\n/)) {
    const n = l.trim().slice(0, 200);
    if (!n || vistos.has(n.toLowerCase())) continue;
    vistos.add(n.toLowerCase());
    out.push(n);
    if (out.length >= 200) break;
  }
  return out;
}

/** El campo `excluir` viaja como JSON de ≤ 4000 caracteres. */
export function excluidosCaben(nombres: string[]): boolean {
  return JSON.stringify(nombres).length <= 3900;
}

export type TramoDiff = LineaDiff | { tipo: "omitidas"; cantidad: number };

/** Reduce un diff a las líneas que cambian y `contexto` líneas alrededor; el resto se resume («N líneas iguales»). */
export function resumirDiff(diff: LineaDiff[], contexto = 2): TramoDiff[] {
  const cerca = new Array<boolean>(diff.length).fill(false);
  diff.forEach((d, i) => {
    if (d.tipo === "igual") return;
    for (let j = Math.max(0, i - contexto); j <= Math.min(diff.length - 1, i + contexto); j++) cerca[j] = true;
  });
  const out: TramoDiff[] = [];
  let omitidas = 0;
  diff.forEach((d, i) => {
    if (cerca[i]) {
      if (omitidas) out.push({ tipo: "omitidas", cantidad: omitidas });
      omitidas = 0;
      out.push(d);
    } else omitidas++;
  });
  if (omitidas) out.push({ tipo: "omitidas", cantidad: omitidas });
  return out;
}

export function hayCambios(diff: LineaDiff[]): boolean {
  return diff.some((d) => d.tipo !== "igual");
}

export type EstadoPropuesta = "proposed" | "applied" | "reviewed" | "dismissed" | "reverted";
export type GrupoPropuesta = "borradores" | "aplicadas" | "cerradas";

export function grupoDe(status: EstadoPropuesta): GrupoPropuesta {
  return status === "proposed" ? "borradores" : status === "applied" ? "aplicadas" : "cerradas";
}

export const ETIQUETA_ESTADO: Record<EstadoPropuesta, string> = {
  proposed: "Borrador",
  applied: "Aplicada",
  reviewed: "Revisada",
  dismissed: "Descartada",
  reverted: "Revertida",
};

/** Qué grupo se abre primero: los borradores si hay; si no, todas. */
export function grupoInicial(estados: EstadoPropuesta[]): GrupoPropuesta | "todas" {
  return estados.some((s) => s === "proposed") ? "borradores" : "todas";
}

/** ¿Hay una estimación de exportación en los estratos que un chat exportado puede tener? */
export function estratosSinEfecto(estratos: Estrato[]): boolean {
  return !estratos.some((e) => ESTRATOS_DE_EXPORTACION.includes(e));
}
