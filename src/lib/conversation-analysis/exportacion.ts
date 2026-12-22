import { zonedWallClockToUtc } from "@/lib/time/slots";
import { phoneKeyOf } from "@/lib/ignored-number";
import type { MensajeAnalizable } from "./compactar";

/**
 * Análisis de conversaciones — LEER UN CHAT EXPORTADO DE WHATSAPP («Exportar chat», .txt). PURA: sin base de datos,
 * sin disco, sin red. Recibe el texto y devuelve mensajes en memoria; quien la llame decide qué hacer con ellos (el
 * análisis nunca los guarda).
 *
 * Formatos que entiende (los habituales; las horas pueden venir en 12 h con «a. m.»/«p. m.», con o sin segundos):
 *   Android:  `31/12/2023, 21:41 - Ana: hola`   ·   `12/31/23, 9:41 PM - Ana: hola`   ·   `31.12.23, 21:41 - …`
 *   iOS:      `[31/12/23, 21:41:05] Ana: hola`   ·   `[31/12/2023, 9:41:05 p. m.] Ana: hola`
 * Los mensajes de varias líneas se unen; las líneas del sistema (cifrado, «cambió su número», mensajes eliminados) se
 * descartan. Las marcas invisibles (LRM, espacio fino de las horas) se limpian antes de leer.
 */

/** Topes de lo que se acepta en una subida. Nada de esto se negocia desde fuera. */
export const EXPORTACION_LIMITES = {
  /** Archivos (.txt o .zip) por subida. */
  maxArchivos: 50,
  /** Un .txt subido directamente. */
  maxBytesTxt: 8 * 1024 * 1024,
  /** Un .zip subido. */
  maxBytesZip: 25 * 1024 * 1024,
  /** Todo lo que se sube junto. */
  maxBytesTotal: 40 * 1024 * 1024,
  /** Entradas del directorio de un .zip que se examinan (solo metadatos; el multimedia nunca se descomprime). */
  maxEntradasZip: 2000,
  /** .txt que se leen de un mismo .zip. */
  maxTxtPorZip: 50,
  /** Un .txt ya descomprimido. */
  maxBytesTxtDescomprimido: 8 * 1024 * 1024,
  /** Todo lo descomprimido de una subida (cinturón contra «zip bombs»). */
  maxBytesDescomprimidoTotal: 32 * 1024 * 1024,
  /** Cuánto puede crecer un .txt al descomprimirse (un chat real rara vez pasa de 15×). */
  maxRatio: 100,
  /** Mensajes que se leen de UN chat. */
  maxMensajesPorChat: 50_000,
} as const;

export type MensajeExportado = {
  /** Hora de pared del teléfono que exportó: `YYYY-MM-DD` y `HH:mm`. Se convierte a instante con la zona del negocio. */
  dia: string;
  hhmm: string;
  autor: string;
  texto: string;
  /** Un adjunto (la exportación sin multimedia solo deja el aviso, nunca el archivo). */
  adjunto: null | "image" | "audio" | "video" | "sticker" | "document";
};

export type ChatParseado = {
  mensajes: MensajeExportado[];
  /** Quienes escribieron, en orden de aparición. */
  autores: string[];
  formato: "android" | "ios";
  /** No había forma de saber si `12/03` es 12 de marzo o 3 de diciembre: se asumió día/mes. */
  fechaAmbigua: boolean;
  /** Mensajes con fecha o autor que no se pudieron leer. */
  descartados: number;
};

/** Marcas que WhatsApp mete y que no son texto: LRM/RLM, controles bidi y la BOM. */
const INVISIBLES = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const ESPACIOS_RAROS = /[\u202f\u00a0\u2007]/g;

const FECHA = String.raw`(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})`;
const HORA = String.raw`(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*([ap])\.?\s?m\.?)?`;
const RE_ANDROID = new RegExp(String.raw`^${FECHA},?\s+${HORA}\s*-\s+(.*)$`, "i");
const RE_IOS = new RegExp(String.raw`^\[${FECHA},?\s+${HORA}\]\s*(.*)$`, "i");

const RE_ELIMINADO =
  /^(se elimin[óo] este mensaje|eliminaste este mensaje|mensaje eliminado|this message was deleted|you deleted this message)\.?$/i;
const RE_OMITIDO =
  /^<?(multimedia omitido|media omitted|imagen omitida|image omitted|video omitido|video omitted|audio omitido|audio omitted|sticker omitido|sticker omitted|documento omitido|document omitted|gif omitido|gif omitted|contacto omitido|contact card omitted|ubicaci[oó]n omitida)>?$/i;
const RE_ADJUNTO = /(\(archivo adjunto\)|\(file attached\))\s*$|^<(adjunto|attached): .*>$/i;

function tipoDeAdjunto(t: string): NonNullable<MensajeExportado["adjunto"]> {
  const s = t.toLowerCase();
  if (/sticker|\bstk-|\.webp\b/.test(s)) return "sticker";
  if (/\.(opus|m4a|mp3|aac|ogg|amr)\b|\bptt-|audio/.test(s)) return "audio";
  if (/\.(mp4|mov|3gp|avi|mkv)\b|\bvid-|video/.test(s)) return "video";
  if (/\.(jpe?g|png|gif|heic)\b|\bimg-|\bpho?to|imagen|image/.test(s)) return "image";
  return "document";
}

type Crudo = { f: [number, number, number]; fLarga: [boolean, boolean, boolean]; h: number; m: number; ap: string | null; resto: string };

function aNum(s: string): number {
  return Number.parseInt(s, 10);
}

/**
 * Lee el texto de una exportación. `null` si no parece una (ninguna línea con fecha y hora al inicio): un archivo
 * vacío, un PDF renombrado o cualquier otro texto no se interpreta a la fuerza.
 */
export function parsearExportacion(texto: string): ChatParseado | null {
  const limpio = texto.replace(INVISIBLES, "").replace(ESPACIOS_RAROS, " ").replace(/\r\n?/g, "\n");
  const lineas = limpio.split("\n");

  type Entrada = Crudo & { cont: string[] };
  const entradas: Entrada[] = [];
  let formato: "android" | "ios" | null = null;
  for (const linea of lineas) {
    const mA: RegExpExecArray | null = formato !== "ios" ? RE_ANDROID.exec(linea) : null;
    const mI: RegExpExecArray | null = !mA && formato !== "android" ? RE_IOS.exec(linea) : null;
    const m = mA ?? mI;
    if (m) {
      formato ??= mA ? "android" : "ios";
      entradas.push({
        f: [aNum(m[1]!), aNum(m[2]!), aNum(m[3]!)],
        fLarga: [m[1]!.length === 4, m[2]!.length === 4, m[3]!.length === 4],
        h: aNum(m[4]!),
        m: aNum(m[5]!),
        ap: m[7] ? m[7].toLowerCase() : null,
        resto: m[8] ?? "",
        cont: [],
      });
    } else if (entradas.length > 0) {
      entradas[entradas.length - 1]!.cont.push(linea);
    }
  }
  if (!formato || entradas.length === 0) return null;

  // Orden de la fecha: año primero (2023-12-31), o día/mes (Latinoamérica, Europa) frente a mes/día (EE. UU.).
  const anioPrimero = entradas.some((e) => e.fLarga[0]);
  let ordenMesDia = false;
  let fechaAmbigua = false;
  if (!anioPrimero) {
    if (entradas.some((e) => e.f[0] > 12)) ordenMesDia = false;
    else if (entradas.some((e) => e.f[1] > 12)) ordenMesDia = true;
    else fechaAmbigua = entradas.some((e) => e.f[0] !== e.f[1]);
  }

  const mensajes: MensajeExportado[] = [];
  const autores: string[] = [];
  let descartados = 0;
  for (const e of entradas) {
    let anio: number;
    let mes: number;
    let dia: number;
    if (anioPrimero) [anio, mes, dia] = e.f;
    else if (ordenMesDia) [mes, dia, anio] = e.f;
    else [dia, mes, anio] = e.f;
    if (anio < 100) anio += 2000;
    let hora = e.h;
    if (e.ap) {
      if (hora < 1 || hora > 12) {
        descartados++;
        continue;
      }
      hora = (hora % 12) + (e.ap === "p" ? 12 : 0);
    }
    if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || anio < 2009 || anio > 2100 || hora > 23 || e.m > 59) {
      descartados++;
      continue;
    }
    // Línea del sistema: no hay «Autor: » (cifrado, «cambió su número», «creó el grupo»…).
    const cuerpo = [e.resto, ...e.cont].join("\n");
    const sep = /^(.{1,80}?): ([\s\S]*)$/.exec(cuerpo) ?? /^(.{1,80}?):$/.exec(cuerpo);
    if (!sep || sep[1]!.includes("\n")) continue;
    const autor = sep[1]!.trim();
    const textoCrudo = (sep[2] ?? "").trim();
    if (!autor || RE_ELIMINADO.test(textoCrudo)) continue;

    let adjunto: MensajeExportado["adjunto"] = null;
    let textoFinal = textoCrudo;
    if (RE_OMITIDO.test(textoCrudo) || RE_ADJUNTO.test(textoCrudo)) {
      adjunto = tipoDeAdjunto(textoCrudo);
      textoFinal = "";
    }
    if (!adjunto && !textoFinal) continue;
    if (!autores.includes(autor)) autores.push(autor);
    mensajes.push({
      dia: `${String(anio).padStart(4, "0")}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`,
      hhmm: `${String(hora).padStart(2, "0")}:${String(e.m).padStart(2, "0")}`,
      autor,
      texto: textoFinal,
      adjunto,
    });
    if (mensajes.length >= EXPORTACION_LIMITES.maxMensajesPorChat) break;
  }
  if (mensajes.length === 0) return null;
  return { mensajes, autores, formato, fechaAmbigua, descartados };
}

/** Quita lo que no es el título de un nombre de archivo: carpeta, extensión y el prefijo «Chat de WhatsApp con». */
export function tituloDeArchivo(nombre: string): string | null {
  const base = nombre.replace(/\\/g, "/").split("/").pop() ?? "";
  const sinExt = base.replace(/\.(txt|zip)$/i, "").trim();
  const m =
    /^(?:chat de whatsapp con|chat de whatsapp -|conversaci[oó]n de whatsapp con|whatsapp chat with|whatsapp chat -|whatsapp chat)\s+(.+)$/i.exec(
      sinExt
    );
  const t = m?.[1]?.replace(/\s*\(\d+\)$/, "").trim(); // «… (1)» de una descarga repetida
  return t ? t : null;
}

const sinAcentos = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Un nombre de persona o de contacto sin guardar (solo un número) comparable entre sí. */
export function normalizarNombre(s: string): string {
  const t = sinAcentos(s).toLowerCase().replace(/\s+/g, " ").trim();
  return esTelefono(t) ? t.replace(/\D/g, "") : t;
}

/** ¿Es un número de teléfono (así aparece un contacto que no está guardado)? */
export function esTelefono(s: string): boolean {
  return /^\+?[\d\s().-]{8,}$/.test(s.trim()) && (s.match(/\d/g)?.length ?? 0) >= 8;
}

/** La llave de teléfono de un título o nombre, o `null` si no es un número. */
export function llaveDeTelefono(s: string): string | null {
  return esTelefono(s) ? phoneKeyOf(s) : null;
}

export type Roles = { cliente: string; equipo: string };
export type MotivoSinRoles = "grupo" | "sin_dialogo" | "equipo_no_encontrado" | "rol_indeterminado";

/**
 * Quién es el cliente y quién el equipo en un chat de DOS personas. El archivo no lo dice: lo da `equipoNombre` (el
 * nombre del negocio tal como sale en el chat) o el título del archivo (el contacto). Sin ninguno de los dos NO se
 * adivina: el chat se omite con su motivo.
 */
export function asignarRoles(
  chat: Pick<ChatParseado, "autores">,
  opts: { titulo?: string | null; equipoNombre?: string | null }
): Roles | MotivoSinRoles {
  if (chat.autores.length > 2) return "grupo";
  if (chat.autores.length < 2) return "sin_dialogo";
  const [a, b] = chat.autores as [string, string];
  const equipoN = opts.equipoNombre ? normalizarNombre(opts.equipoNombre) : "";
  if (equipoN) {
    if (normalizarNombre(a) === equipoN) return { equipo: a, cliente: b };
    if (normalizarNombre(b) === equipoN) return { equipo: b, cliente: a };
    return "equipo_no_encontrado";
  }
  const tituloN = opts.titulo ? normalizarNombre(opts.titulo) : "";
  if (tituloN) {
    if (normalizarNombre(a) === tituloN) return { cliente: a, equipo: b };
    if (normalizarNombre(b) === tituloN) return { cliente: b, equipo: a };
  }
  return "rol_indeterminado";
}

/** Los mensajes de un chat como los entiende el análisis: el cliente entra, el equipo sale (a mano, desde el teléfono). */
export function mensajesAnalizables(chat: Pick<ChatParseado, "mensajes">, roles: Roles, zonaHoraria: string): MensajeAnalizable[] {
  const out: MensajeAnalizable[] = [];
  for (const m of chat.mensajes) {
    const fecha = zonedWallClockToUtc(m.dia, m.hhmm, zonaHoraria);
    if (!fecha) continue;
    const entrante = m.autor === roles.cliente;
    out.push({
      direction: entrante ? "in" : "out",
      origin: entrante ? null : "manual",
      aiGenerated: false,
      type: m.adjunto ?? "text",
      text: m.texto,
      createdAt: fecha,
    });
  }
  return out;
}
