import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  asignarRoles,
  EXPORTACION_LIMITES as L,
  esTelefono,
  llaveDeTelefono,
  mensajesAnalizables,
  parsearExportacion,
  tituloDeArchivo,
} from "@/lib/conversation-analysis/exportacion";
import { ExportacionError, leerExportaciones } from "@/server/conversation-analysis/exportacion";
import { leerTxtDeZip, ZipError } from "@/server/conversation-analysis/zip";

/**
 * Spec 049, Paso 3 — el lector de chats exportados de WhatsApp: formatos de Android e iOS, .txt y .zip, límites y
 * archivos hostiles. Todo en memoria: ninguna de estas pruebas necesita base de datos ni disco.
 */

const ANDROID = [
  "31/12/2023, 21:41 - Los mensajes y llamadas están cifrados de extremo a extremo. Nadie fuera de este chat puede leerlos.",
  "31/12/2023, 21:41 - Ana López: Hola, quiero agendar un corte",
  "31/12/2023, 21:43 - Barbería Luvo: Hola Ana, ¿qué día te viene bien?",
  "31/12/2023, 21:50 - Ana López: El jueves",
  "por la tarde, mi correo es ana@mail.com",
  "31/12/2023, 21:51 - Barbería Luvo: <Multimedia omitido>",
  "01/01/2024, 8:02 - Ana López: Se eliminó este mensaje",
  "01/01/2024, 8:03 - Ana López: IMG-20240101-WA0001.jpg (archivo adjunto)",
  "01/01/2024, 8:04 - Ana López cambió su número de teléfono a uno nuevo",
].join("\n");

const IOS = [
  "\u200e[31/12/23, 9:41:05 p. m.] Ana López: \u200eHola, quiero agendar",
  "[31/12/23, 9:43:10 p.\u202fm.] Barbería Luvo: Hola Ana",
  "[01/01/24, 8:02:00 a. m.] Ana López: \u200e<adjunto: 00000012-PHOTO-2024-01-01-08-02-00.jpg>",
  "[01/01/24, 8:05:00 a. m.] Ana López: ¿Y el precio?",
].join("\n");

describe("parsearExportacion — formatos", () => {
  it("Android 24 h: autores, multilínea, adjuntos, y descarta cifrado, eliminados y cambios del sistema", () => {
    const c = parsearExportacion(ANDROID)!;
    expect(c.formato).toBe("android");
    expect(c.autores).toEqual(["Ana López", "Barbería Luvo"]);
    expect(c.mensajes.map((m) => [m.autor, m.texto, m.adjunto])).toEqual([
      ["Ana López", "Hola, quiero agendar un corte", null],
      ["Barbería Luvo", "Hola Ana, ¿qué día te viene bien?", null],
      ["Ana López", "El jueves\npor la tarde, mi correo es ana@mail.com", null],
      ["Barbería Luvo", "", "document"],
      ["Ana López", "", "image"],
    ]);
    expect(c.mensajes[0]).toMatchObject({ dia: "2023-12-31", hhmm: "21:41" });
    expect(c.mensajes[4]).toMatchObject({ dia: "2024-01-01", hhmm: "08:03" });
  });

  it("iOS con corchetes, segundos, «p. m.» con espacio fino y marcas invisibles", () => {
    const c = parsearExportacion(IOS)!;
    expect(c.formato).toBe("ios");
    expect(c.mensajes.map((m) => [m.hhmm, m.autor, m.texto, m.adjunto])).toEqual([
      ["21:41", "Ana López", "Hola, quiero agendar", null],
      ["21:43", "Barbería Luvo", "Hola Ana", null],
      ["08:02", "Ana López", "", "image"],
      ["08:05", "Ana López", "¿Y el precio?", null],
    ]);
  });

  it("Android en 12 h con «PM»/«a. m.» y fecha mes/día (la detecta porque un día pasa de 12)", () => {
    const t = ["12/31/23, 9:41 PM - Ana: hola", "1/2/24, 12:05 AM - Luvo: buenas", "1/2/24, 12:30 PM - Ana: ok"].join("\n");
    const c = parsearExportacion(t)!;
    expect(c.mensajes.map((m) => `${m.dia} ${m.hhmm}`)).toEqual(["2023-12-31 21:41", "2024-01-02 00:05", "2024-01-02 12:30"]);
    expect(c.fechaAmbigua).toBe(false);
  });

  it("día/mes cuando algún día pasa de 12; ambigua si no hay forma de saberlo (se asume día/mes y se avisa)", () => {
    expect(parsearExportacion("13/02/24, 10:00 - A: x\n14/02/24, 10:01 - B: y")!.mensajes[0]!.dia).toBe("2024-02-13");
    const amb = parsearExportacion("03/04/24, 10:00 - A: x\n05/06/24, 10:01 - B: y")!;
    expect(amb.mensajes[0]!.dia).toBe("2024-04-03");
    expect(amb.fechaAmbigua).toBe(true);
  });

  it("fecha con puntos o con el año primero", () => {
    expect(parsearExportacion("31.12.23, 21:41 - A: x\n01.01.24, 08:00 - B: y")!.mensajes[1]!.dia).toBe("2024-01-01");
    expect(parsearExportacion("2024-01-05, 21:41 - A: x\n2024-01-06, 08:00 - B: y")!.mensajes[0]!.dia).toBe("2024-01-05");
  });

  it("un texto que no es una exportación (vacío, ruido, una sola línea de sistema) NO se interpreta", () => {
    expect(parsearExportacion("")).toBeNull();
    expect(parsearExportacion("hola esto es un texto cualquiera\notra línea")).toBeNull();
    expect(parsearExportacion("%PDF-1.7 ...")).toBeNull();
    expect(parsearExportacion("31/12/2023, 21:41 - Los mensajes están cifrados.")).toBeNull();
    // Fechas imposibles se descartan y se cuentan.
    expect(parsearExportacion("45/13/2023, 21:41 - A: x")).toBeNull();
  });

  it("topa los mensajes que lee de un chat", () => {
    const grande = Array.from({ length: L.maxMensajesPorChat + 500 }, (_, i) => `01/01/2024, 10:00 - ${i % 2 ? "A" : "B"}: m${i}`).join("\n");
    expect(parsearExportacion(grande)!.mensajes).toHaveLength(L.maxMensajesPorChat);
  });
});

describe("roles, títulos y mensajes analizables", () => {
  it("el título del archivo sale del nombre (Android, inglés, iOS vía el .zip, descarga repetida)", () => {
    expect(tituloDeArchivo("Chat de WhatsApp con Ana López.txt")).toBe("Ana López");
    expect(tituloDeArchivo("WhatsApp Chat with +51 987 654 321.txt")).toBe("+51 987 654 321");
    expect(tituloDeArchivo("WhatsApp Chat - Ana López.zip")).toBe("Ana López");
    expect(tituloDeArchivo("carpeta/Chat de WhatsApp con Ana (1).txt")).toBe("Ana");
    expect(tituloDeArchivo("_chat.txt")).toBeNull();
  });

  it("el cliente es el del título y el equipo el otro; `equipo` manda sobre el título; sin ninguno NO se adivina", () => {
    const chat = { autores: ["Ana López", "Barbería Luvo"] };
    expect(asignarRoles(chat, { titulo: "ana lopez" })).toEqual({ cliente: "Ana López", equipo: "Barbería Luvo" });
    expect(asignarRoles(chat, { equipoNombre: "BARBERÍA LUVO" })).toEqual({ cliente: "Ana López", equipo: "Barbería Luvo" });
    expect(asignarRoles(chat, { equipoNombre: "Otro negocio" })).toBe("equipo_no_encontrado");
    expect(asignarRoles(chat, {})).toBe("rol_indeterminado");
    expect(asignarRoles(chat, { titulo: "Nadie" })).toBe("rol_indeterminado");
    expect(asignarRoles({ autores: ["A", "B", "C"] }, { titulo: "A" })).toBe("grupo");
    expect(asignarRoles({ autores: ["A"] }, { titulo: "A" })).toBe("sin_dialogo");
  });

  it("teléfonos: un contacto sin guardar aparece como número y se compara con la lista de ignorados (521→52)", () => {
    expect(esTelefono("+51 987 654 321")).toBe(true);
    expect(esTelefono("Ana 2024")).toBe(false);
    expect(llaveDeTelefono("+51 987-654-321")).toBe("51987654321");
    expect(llaveDeTelefono("+52 1 55 1234 5678")).toBe("525512345678");
    expect(llaveDeTelefono("Ana")).toBeNull();
  });

  it("la hora del archivo es la del negocio: 21:41 en Lima son las 02:41 UTC del día siguiente; el cliente entra y el equipo sale", () => {
    const c = parsearExportacion(ANDROID)!;
    const ms = mensajesAnalizables(c, { cliente: "Ana López", equipo: "Barbería Luvo" }, "America/Lima");
    expect(ms[0]).toMatchObject({ direction: "in", origin: null, aiGenerated: false, text: "Hola, quiero agendar un corte" });
    expect(ms[0]!.createdAt.toISOString()).toBe("2024-01-01T02:41:00.000Z");
    expect(ms[1]).toMatchObject({ direction: "out", origin: "manual" });
    expect(ms[3]).toMatchObject({ direction: "out", type: "document", text: "" });
  });
});

/** Un .zip a mano (sin dependencias): entradas con método 0 (sin comprimir) o 8 (deflate). */
function zip(
  entradas: { nombre: string; datos: Buffer; metodo?: 0 | 8; flags?: number; declarado?: number }[],
  opts: { sinFin?: boolean } = {}
): Buffer {
  const locales: Buffer[] = [];
  const centrales: Buffer[] = [];
  let offset = 0;
  for (const e of entradas) {
    const metodo = e.metodo ?? 8;
    const comp = metodo === 8 ? deflateRawSync(e.datos) : e.datos;
    const nombre = Buffer.from(e.nombre);
    const sin = e.declarado ?? e.datos.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.flags ?? 0, 6);
    local.writeUInt16LE(metodo, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(sin, 22);
    local.writeUInt16LE(nombre.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.flags ?? 0, 8);
    central.writeUInt16LE(metodo, 10);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(sin, 24);
    central.writeUInt16LE(nombre.length, 28);
    central.writeUInt32LE(offset, 42);
    locales.push(local, nombre, comp);
    centrales.push(central, nombre);
    offset += 30 + nombre.length + comp.length;
  }
  const cd = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(opts.sinFin ? 0 : 0x06054b50, 0);
  fin.writeUInt16LE(entradas.length, 8);
  fin.writeUInt16LE(entradas.length, 10);
  fin.writeUInt32LE(cd.length, 12);
  fin.writeUInt32LE(offset, 16);
  return Buffer.concat([...locales, cd, fin]);
}

const lim = {
  maxEntradas: L.maxEntradasZip,
  maxArchivos: L.maxTxtPorZip,
  maxBytesArchivo: L.maxBytesTxtDescomprimido,
  presupuestoBytes: L.maxBytesDescomprimidoTotal,
  maxRatio: L.maxRatio,
};
const cod = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof ZipError ? e.code : `otro:${String(e)}`;
  }
  return "ok";
};

describe("leerTxtDeZip — en memoria y a prueba de archivos hostiles", () => {
  const txt = Buffer.from(ANDROID);

  it("saca los .txt (deflate y sin comprimir) y NUNCA descomprime el multimedia ni la basura de macOS", () => {
    const z = zip([
      { nombre: "Chat de WhatsApp con Ana.txt", datos: txt },
      { nombre: "IMG-0001.jpg", datos: Buffer.alloc(5000, 1) },
      { nombre: "__MACOSX/._Chat.txt", datos: Buffer.from("x") },
      { nombre: "dir/", datos: Buffer.alloc(0), metodo: 0 },
      { nombre: "_chat.txt", datos: txt, metodo: 0 },
      { nombre: "../../etc/pasa.txt", datos: txt },
    ]);
    const r = leerTxtDeZip(z, lim);
    expect(r.archivos.map((a) => a.nombre)).toEqual(["Chat de WhatsApp con Ana.txt", "_chat.txt"]);
    expect(r.archivos[0]!.bytes.toString()).toBe(ANDROID);
    expect(r.bytesDescomprimidos).toBe(txt.length * 2);
  });

  it("zip bomb: el tamaño DECLARADO enorme se rechaza sin descomprimir", () => {
    const bomba = zip([{ nombre: "a.txt", datos: Buffer.alloc(L.maxBytesTxtDescomprimido + 1, 0) }]);
    expect(bomba.length).toBeLessThan(50_000);
    expect(cod(() => leerTxtDeZip(bomba, lim))).toBe("demasiado_grande");
  });

  it("zip bomb que MIENTE en el tamaño: la descompresión se corta al llegar al tope", () => {
    const miente = zip([{ nombre: "a.txt", datos: Buffer.alloc(L.maxBytesTxtDescomprimido * 3, 0), declarado: 100 }]);
    expect(cod(() => leerTxtDeZip(miente, lim))).toBe("demasiado_grande");
  });

  it("el presupuesto total de descompresión de la subida se respeta", () => {
    const z = zip([{ nombre: "a.txt", datos: Buffer.from("x".repeat(60_000)) }, { nombre: "b.txt", datos: Buffer.from("y".repeat(60_000)) }]);
    expect(cod(() => leerTxtDeZip(z, { ...lim, maxRatio: 10_000, presupuestoBytes: 100_000 }))).toBe("demasiado_grande");
  });

  it("un factor de crecimiento sospechoso se rechaza", () => {
    const z = zip([{ nombre: "a.txt", datos: Buffer.alloc(2_000_000, 65) }]);
    expect(cod(() => leerTxtDeZip(z, lim))).toBe("demasiado_grande");
  });

  it("corrupto, truncado, vacío, sin chats, cifrado y zip64 se rechazan con su código", () => {
    expect(cod(() => leerTxtDeZip(Buffer.from("no soy un zip, solo texto largo largo largo"), lim))).toBe("corrupto");
    expect(cod(() => leerTxtDeZip(Buffer.alloc(10), lim))).toBe("corrupto");
    expect(cod(() => leerTxtDeZip(zip([{ nombre: "a.txt", datos: txt }], { sinFin: true }), lim))).toBe("corrupto");
    const z = zip([{ nombre: "a.txt", datos: txt }]);
    const cortado = z.subarray(0, 40);
    expect(cod(() => leerTxtDeZip(cortado, lim))).toBe("corrupto");
    expect(cod(() => leerTxtDeZip(zip([{ nombre: "foto.jpg", datos: Buffer.from("x") }]), lim))).toBe("vacio");
    expect(cod(() => leerTxtDeZip(zip([{ nombre: "a.txt", datos: txt, flags: 1 }]), lim))).toBe("no_soportado");
    const z64 = zip([{ nombre: "a.txt", datos: txt }]);
    z64.writeUInt32LE(0xffffffff, z64.length - 22 + 16);
    expect(cod(() => leerTxtDeZip(z64, lim))).toBe("no_soportado");
    // Datos que no son deflate válido.
    const roto = zip([{ nombre: "a.txt", datos: txt }]);
    roto.fill(0xff, 30 + 5, 30 + 5 + 10);
    expect(cod(() => leerTxtDeZip(roto, lim))).toBe("corrupto");
  });

  it("demasiadas entradas (multimedia incluido) pide exportar sin multimedia; el tope por .zip omite el resto y lo cuenta", () => {
    const muchas = zip(Array.from({ length: 30 }, (_, i) => ({ nombre: `f${i}.jpg`, datos: Buffer.from("x") })).concat([{ nombre: "a.txt", datos: txt }]));
    expect(cod(() => leerTxtDeZip(muchas, { ...lim, maxEntradas: 10 }))).toBe("demasiadas_entradas");
    const z = zip(Array.from({ length: 5 }, (_, i) => ({ nombre: `c${i}.txt`, datos: txt })));
    const r = leerTxtDeZip(z, { ...lim, maxArchivos: 3 });
    expect([r.archivos.length, r.omitidos]).toEqual([3, 2]);
  });
});

const sube = (nombre: string, datos: Buffer | string) => ({ nombre, bytes: new Uint8Array(Buffer.from(datos)) });

describe("leerExportaciones — la subida completa", () => {
  it(".txt de Android y .zip de iOS juntos: cada chat con su cliente y su equipo", () => {
    const r = leerExportaciones([
      sube("Chat de WhatsApp con Ana López.txt", ANDROID),
      sube("WhatsApp Chat - Ana López.zip", zip([{ nombre: "_chat.txt", datos: Buffer.from(IOS) }])),
    ]);
    expect(r.rechazos).toEqual([]);
    expect(r.chats.map((c) => [c.chat.formato, c.roles.cliente, c.roles.equipo])).toEqual([
      ["android", "Ana López", "Barbería Luvo"],
      ["ios", "Ana López", "Barbería Luvo"],
    ]);
    expect(r.chats[1]!.titulo).toBe("Ana López"); // del nombre del .zip: el `_chat.txt` no lo trae
  });

  it("un archivo malo se rechaza con su motivo y NO tira a los demás", () => {
    const r = leerExportaciones([
      sube("Chat de WhatsApp con Ana López.txt", ANDROID),
      sube("vacio.txt", ""),
      sube("foto.png", "x"),
      sube("falso.txt", Buffer.concat([Buffer.from("%PDF"), Buffer.alloc(100)])),
      sube("notas.txt", "esto no es un chat de whatsapp"),
      sube("grupo.txt", "01/01/2024, 10:00 - A: x\n01/01/2024, 10:01 - B: y\n01/01/2024, 10:02 - C: z"),
      sube("sin-contacto.txt", ANDROID),
      sube("roto.zip", "PK\u0003\u0004 no es un zip de verdad"),
      sube("vacio.zip", zip([{ nombre: "foto.jpg", datos: Buffer.from("x") }])),
    ]);
    expect(r.chats).toHaveLength(1);
    expect(r.rechazos).toEqual([
      { archivo: "vacio.txt", motivo: "vacio" },
      { archivo: "foto.png", motivo: "no_soportado" },
      { archivo: "falso.txt", motivo: "no_es_exportacion" },
      { archivo: "notas.txt", motivo: "no_es_exportacion" },
      { archivo: "grupo.txt", motivo: "grupo" },
      { archivo: "sin-contacto.txt", motivo: "rol_indeterminado" },
      { archivo: "roto.zip", motivo: "corrupto" },
      { archivo: "vacio.zip", motivo: "zip_vacio" },
    ]);
  });

  it("`equipo` resuelve los archivos sin el contacto en el nombre", () => {
    const r = leerExportaciones([sube("sin-contacto.txt", ANDROID)], { equipoNombre: "barberia luvo" });
    expect(r.chats[0]!.roles).toEqual({ cliente: "Ana López", equipo: "Barbería Luvo" });
  });

  it("topes de la subida: sin archivos, demasiados archivos, demasiados bytes; y tamaños por archivo", () => {
    const code = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e instanceof ExportacionError ? e.code : "otro";
      }
      return "ok";
    };
    expect(code(() => leerExportaciones([]))).toBe("sin_archivos");
    expect(code(() => leerExportaciones(Array.from({ length: L.maxArchivos + 1 }, (_, i) => sube(`${i}.txt`, "x"))))).toBe("demasiados_archivos");
    const grande = { nombre: "g.txt", bytes: new Uint8Array(L.maxBytesTotal + 1) };
    expect(code(() => leerExportaciones([grande]))).toBe("subida_demasiado_grande");
    const r = leerExportaciones([{ nombre: "g.txt", bytes: new Uint8Array(L.maxBytesTxt + 1).fill(65) }, { nombre: "z.zip", bytes: new Uint8Array(L.maxBytesZip + 1).fill(80) }]);
    expect(r.rechazos.map((x) => x.motivo)).toEqual(["demasiado_grande", "no_soportado"]);
  });

  it("un .zip con el multimedia dentro: solo se lee el chat", () => {
    const z = zip([{ nombre: "Chat de WhatsApp con Ana López.txt", datos: Buffer.from(ANDROID) }, { nombre: "IMG-1.jpg", datos: Buffer.alloc(200_000, 7) }]);
    const r = leerExportaciones([sube("export.zip", z)]);
    expect(r.chats).toHaveLength(1);
  });
});

describe("no persistencia: el lector no puede escribir nada", () => {
  const codigo = (ruta: string) =>
    readFileSync(ruta, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

  it("ni el lector, ni el .zip, ni el análisis puro importan la base, el disco o la red", () => {
    for (const f of [
      "src/lib/conversation-analysis/exportacion.ts",
      "src/server/conversation-analysis/exportacion.ts",
      "src/server/conversation-analysis/zip.ts",
    ]) {
      const c = codigo(f);
      expect(c, f).not.toMatch(/@\/lib\/db|getDb|node:fs|node:child_process|node:http|fetch\(|writeFile|createWriteStream|\.insert\(|\.update\(/);
    }
  });

  it("la fuente de exportación solo LEE la lista de ignorados: ningún insert, update ni escritura", () => {
    const c = codigo("src/server/conversation-analysis/fuente-exportacion.ts");
    expect(c).not.toMatch(/getDb|node:fs|writeFile|\.insert\(|\.update\(|\.delete\(/);
  });
});
