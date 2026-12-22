import {
  asignarRoles,
  EXPORTACION_LIMITES as L,
  parsearExportacion,
  tituloDeArchivo,
  type ChatParseado,
  type MotivoSinRoles,
  type Roles,
} from "@/lib/conversation-analysis/exportacion";
import { leerTxtDeZip, ZipError } from "./zip";

/**
 * Análisis de conversaciones — LEER UNA SUBIDA de exportaciones de WhatsApp (.txt y .zip), TODO EN MEMORIA. Este
 * módulo no importa la base ni el disco: lo que lee solo existe mientras dura la corrida y no se escribe en ningún
 * sitio. Los topes (cantidad, bytes, descompresión) son duros; un archivo que no cumple se rechaza con su motivo y no
 * tira a los demás, salvo que se pase el total de la subida (todo se rechaza).
 */

export type ArchivoSubido = { nombre: string; bytes: Uint8Array };

export class ExportacionError extends Error {
  constructor(
    readonly code: "sin_archivos" | "demasiados_archivos" | "subida_demasiado_grande",
    message: string
  ) {
    super(message);
    this.name = "ExportacionError";
  }
}

export type MotivoRechazo =
  | "vacio"
  | "demasiado_grande"
  | "no_soportado"
  | "corrupto"
  | "no_es_exportacion"
  | "zip_vacio"
  | "zip_demasiadas_entradas"
  | MotivoSinRoles;

export type ChatExportado = {
  /** El nombre del archivo del que salió (para que quien sube sepa cuál es; no se guarda). */
  archivo: string;
  titulo: string | null;
  chat: ChatParseado;
  roles: Roles;
};

export type Rechazo = { archivo: string; motivo: MotivoRechazo };

export type LecturaExportacion = {
  chats: ChatExportado[];
  rechazos: Rechazo[];
  /** Cuántos .txt de un .zip no se leyeron por el tope por .zip. */
  omitidosPorTope: number;
  archivosLeidos: number;
};

const esZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);

/** Un texto con bytes NUL no es un chat (un binario renombrado). */
function decodificar(bytes: Uint8Array): string | null {
  const muestra = bytes.subarray(0, 4096);
  if (muestra.includes(0)) return null;
  return new TextDecoder("utf-8").decode(bytes);
}

export function leerExportaciones(
  archivos: ArchivoSubido[],
  opts: { equipoNombre?: string | null } = {}
): LecturaExportacion {
  if (archivos.length === 0) throw new ExportacionError("sin_archivos", "Sube al menos un archivo .txt o .zip");
  if (archivos.length > L.maxArchivos) {
    throw new ExportacionError("demasiados_archivos", `Máximo ${L.maxArchivos} archivos por subida`);
  }
  if (archivos.reduce((s, a) => s + a.bytes.length, 0) > L.maxBytesTotal) {
    throw new ExportacionError("subida_demasiado_grande", "La subida pesa demasiado; exporta los chats SIN multimedia");
  }

  const chats: ChatExportado[] = [];
  const rechazos: Rechazo[] = [];
  let omitidosPorTope = 0;
  let presupuesto: number = L.maxBytesDescomprimidoTotal;

  const procesarTexto = (nombre: string, bytes: Uint8Array, tituloAlterno: string | null) => {
    if (bytes.length === 0) return rechazos.push({ archivo: nombre, motivo: "vacio" });
    if (bytes.length > L.maxBytesTxtDescomprimido) return rechazos.push({ archivo: nombre, motivo: "demasiado_grande" });
    const texto = decodificar(bytes);
    const chat = texto === null ? null : parsearExportacion(texto);
    if (!chat) return rechazos.push({ archivo: nombre, motivo: "no_es_exportacion" });
    const titulo = tituloDeArchivo(nombre) ?? tituloAlterno;
    const roles = asignarRoles(chat, { titulo, equipoNombre: opts.equipoNombre });
    if (typeof roles === "string") return rechazos.push({ archivo: nombre, motivo: roles });
    chats.push({ archivo: nombre, titulo, chat, roles });
  };

  for (const a of archivos) {
    const nombre = a.nombre || "archivo";
    if (a.bytes.length === 0) {
      rechazos.push({ archivo: nombre, motivo: "vacio" });
      continue;
    }
    const zip = esZip(a.bytes);
    if (!zip && !/\.txt$/i.test(nombre)) {
      rechazos.push({ archivo: nombre, motivo: "no_soportado" });
      continue;
    }
    if (zip) {
      if (!/\.zip$/i.test(nombre)) {
        rechazos.push({ archivo: nombre, motivo: "no_soportado" });
        continue;
      }
      if (a.bytes.length > L.maxBytesZip) {
        rechazos.push({ archivo: nombre, motivo: "demasiado_grande" });
        continue;
      }
      try {
        const lectura = leerTxtDeZip(Buffer.from(a.bytes.buffer, a.bytes.byteOffset, a.bytes.byteLength), {
          maxEntradas: L.maxEntradasZip,
          maxArchivos: L.maxTxtPorZip,
          maxBytesArchivo: L.maxBytesTxtDescomprimido,
          presupuestoBytes: presupuesto,
          maxRatio: L.maxRatio,
        });
        presupuesto -= lectura.bytesDescomprimidos;
        omitidosPorTope += lectura.omitidos;
        // El `_chat.txt` de iOS no trae el contacto: el título sale del nombre del .zip («WhatsApp Chat - Ana.zip»).
        const tituloZip = tituloDeArchivo(nombre);
        for (const f of lectura.archivos) procesarTexto(f.nombre, f.bytes, tituloZip);
      } catch (err) {
        if (!(err instanceof ZipError)) throw err;
        const motivo: MotivoRechazo =
          err.code === "vacio" ? "zip_vacio" : err.code === "demasiadas_entradas" ? "zip_demasiadas_entradas" : err.code;
        rechazos.push({ archivo: nombre, motivo });
      }
      continue;
    }
    if (a.bytes.length > L.maxBytesTxt) {
      rechazos.push({ archivo: nombre, motivo: "demasiado_grande" });
      continue;
    }
    procesarTexto(nombre, a.bytes, null);
  }
  return { chats, rechazos, omitidosPorTope, archivosLeidos: archivos.length };
}
