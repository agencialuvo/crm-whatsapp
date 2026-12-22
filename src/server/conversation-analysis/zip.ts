import { inflateRawSync } from "node:zlib";

/**
 * Lector mínimo de .zip EN MEMORIA, solo para sacar los `.txt` de una exportación de WhatsApp. Sin disco, sin
 * dependencias y con cinturones contra archivos hostiles: solo se descomprime lo que se pide (el multimedia nunca),
 * la salida de cada entrada está TOPADA mientras se descomprime (no se confía en el tamaño que declara el archivo),
 * y el total y el factor de crecimiento también. Cifrado, zip64 y métodos raros se rechazan.
 */

export class ZipError extends Error {
  constructor(
    readonly code: "corrupto" | "no_soportado" | "demasiado_grande" | "demasiadas_entradas" | "vacio",
    message: string
  ) {
    super(message);
    this.name = "ZipError";
  }
}

export type LimitesZip = {
  maxEntradas: number;
  maxArchivos: number;
  maxBytesArchivo: number;
  /** Lo que queda de presupuesto de descompresión para TODA la subida. */
  presupuestoBytes: number;
  maxRatio: number;
};

export type ArchivoDeZip = { nombre: string; bytes: Buffer };
export type LecturaZip = { archivos: ArchivoDeZip[]; bytesDescomprimidos: number; omitidos: number };

const SIG_EOCD = 0x06054b50;
const SIG_CD = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

/** Los .txt de un zip, descomprimidos en memoria (`omitidos`: entradas .txt que no se leyeron por el tope por zip). */
export function leerTxtDeZip(zip: Buffer, lim: LimitesZip): LecturaZip {
  if (zip.length < 22) throw new ZipError("corrupto", "El .zip está vacío o incompleto");

  // Fin del directorio central: en los últimos 64 KB (22 bytes + comentario).
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (zip.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("corrupto", "No es un .zip válido");
  const total = zip.readUInt16LE(eocd + 10);
  const cdSize = zip.readUInt32LE(eocd + 12);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipError("no_soportado", "Los .zip de formato zip64 no se aceptan");
  }
  if (total > lim.maxEntradas) {
    throw new ZipError("demasiadas_entradas", `El .zip trae ${total} archivos; vuelve a exportar el chat SIN multimedia`);
  }
  if (cdOffset + cdSize > eocd || cdOffset > zip.length) throw new ZipError("corrupto", "El .zip está dañado");

  type Entrada = { nombre: string; metodo: number; comp: number; sin: number; local: number; cifrada: boolean };
  const candidatas: Entrada[] = [];
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== SIG_CD) throw new ZipError("corrupto", "El .zip está dañado");
    const flags = zip.readUInt16LE(p + 8);
    const metodo = zip.readUInt16LE(p + 10);
    const comp = zip.readUInt32LE(p + 20);
    const sin = zip.readUInt32LE(p + 24);
    const nLen = zip.readUInt16LE(p + 28);
    const xLen = zip.readUInt16LE(p + 30);
    const cLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    if (p + 46 + nLen > zip.length) throw new ZipError("corrupto", "El .zip está dañado");
    const nombre = zip.toString("utf8", p + 46, p + 46 + nLen);
    p += 46 + nLen + xLen + cLen;
    const base = nombre.split("/").pop() ?? "";
    // Solo .txt reales: ni carpetas, ni la basura `__MACOSX/` de macOS, ni nombres con `..`.
    if (!/\.txt$/i.test(nombre) || nombre.endsWith("/") || nombre.startsWith("__MACOSX/") || base.startsWith("._") || nombre.includes("..")) continue;
    candidatas.push({ nombre, metodo, comp, sin, local, cifrada: (flags & 1) !== 0 });
  }
  if (candidatas.length === 0) throw new ZipError("vacio", "El .zip no trae ningún chat (.txt)");

  const archivos: ArchivoDeZip[] = [];
  let usado = 0;
  const aLeer = candidatas.slice(0, lim.maxArchivos);
  for (const e of aLeer) {
    if (e.cifrada) throw new ZipError("no_soportado", "El .zip está protegido con contraseña");
    if (e.metodo !== 0 && e.metodo !== 8) throw new ZipError("no_soportado", "El .zip usa una compresión no admitida");
    // El tamaño declarado sirve para rechazar rápido; lo que cuenta es lo que de verdad sale al descomprimir.
    if (e.sin > lim.maxBytesArchivo) throw new ZipError("demasiado_grande", "Un chat del .zip es demasiado grande");
    if (e.comp > 0 && e.sin / e.comp > lim.maxRatio) throw new ZipError("demasiado_grande", "El .zip se descomprime de forma sospechosa");
    if (e.local + 30 > zip.length || zip.readUInt32LE(e.local) !== SIG_LOCAL) throw new ZipError("corrupto", "El .zip está dañado");
    const start = e.local + 30 + zip.readUInt16LE(e.local + 26) + zip.readUInt16LE(e.local + 28);
    const end = start + e.comp;
    if (end > zip.length) throw new ZipError("corrupto", "El .zip está dañado");
    const crudo = zip.subarray(start, end);
    const tope = Math.min(lim.maxBytesArchivo, lim.presupuestoBytes - usado);
    if (tope <= 0) throw new ZipError("demasiado_grande", "Las exportaciones pesan demasiado");
    let bytes: Buffer;
    if (e.metodo === 0) {
      if (crudo.length > tope) throw new ZipError("demasiado_grande", "Un chat del .zip es demasiado grande");
      bytes = Buffer.from(crudo);
    } else {
      try {
        // `maxOutputLength` corta la descompresión AL LLEGAR al tope: una bomba nunca llena la memoria.
        bytes = inflateRawSync(crudo, { maxOutputLength: tope });
      } catch (err) {
        const codigo = (err as { code?: string }).code;
        if (codigo === "ERR_BUFFER_TOO_LARGE") throw new ZipError("demasiado_grande", "Un chat del .zip es demasiado grande");
        throw new ZipError("corrupto", "El .zip está dañado");
      }
    }
    if (crudo.length > 0 && bytes.length / crudo.length > lim.maxRatio) {
      throw new ZipError("demasiado_grande", "El .zip se descomprime de forma sospechosa");
    }
    usado += bytes.length;
    archivos.push({ nombre: e.nombre, bytes });
  }
  return { archivos, bytesDescomprimidos: usado, omitidos: candidatas.length - aLeer.length };
}
