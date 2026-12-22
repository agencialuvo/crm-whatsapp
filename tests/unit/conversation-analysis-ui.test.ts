import { describe, expect, it } from "vitest";
import { compararTextos, valorNuevoDe } from "@/lib/conversation-analysis/bloques";
import { parametrosAnalisisSchema } from "@/lib/conversation-analysis/parametros";
import {
  ENTRADA_DEFECTO,
  MB,
  consultaDeParametros,
  errorDeArchivos,
  errorDeEntrada,
  estratosSinEfecto,
  excluidosCaben,
  firmaDeExportacion,
  formatearTokens,
  grupoDe,
  grupoInicial,
  hayCambios,
  parametrosDeEntrada,
  parsearExcluidos,
  porcentajeDeTope,
  resumirDiff,
} from "@/lib/conversation-analysis/ui";

describe("panel de análisis — parámetros alineados con el servidor (Paso 5)", () => {
  it("la entrada por defecto es válida y produce parámetros que el esquema del servidor acepta", () => {
    expect(errorDeEntrada(ENTRADA_DEFECTO)).toBeNull();
    const p = parametrosDeEntrada(ENTRADA_DEFECTO);
    expect(parametrosAnalisisSchema.safeParse(p).success).toBe(true);
  });

  it("todo lo que el panel da por válido lo acepta el servidor, y lo inválido no sale", () => {
    for (const chats of [10, 15, 20, 30, 40, 50]) for (const m of [30, 50, 80, 120]) {
      const e = { ...ENTRADA_DEFECTO, chats, mensajesPorChat: m };
      expect(errorDeEntrada(e)).toBeNull();
      expect(parametrosAnalisisSchema.safeParse(parametrosDeEntrada(e)).success).toBe(true);
    }
    expect(errorDeEntrada({ ...ENTRADA_DEFECTO, chats: 45 })).toMatch(/Chats/);
    expect(errorDeEntrada({ ...ENTRADA_DEFECTO, chats: 60 })).toMatch(/Chats/);
    expect(errorDeEntrada({ ...ENTRADA_DEFECTO, mensajesPorChat: 100 })).toMatch(/Mensajes/);
    for (const v of ["", "29", "181", "12.5", "abc", "-30"]) expect(errorDeEntrada({ ...ENTRADA_DEFECTO, ventanaDias: v })).toMatch(/Ventana/);
    for (const v of ["30", "180", " 90 "]) expect(errorDeEntrada({ ...ENTRADA_DEFECTO, ventanaDias: v })).toBeNull();
    expect(errorDeEntrada({ ...ENTRADA_DEFECTO, estratos: [] })).toMatch(/al menos un tipo/);
  });

  it("los estratos salen en el orden canónico y la consulta de estimación los lleva", () => {
    const p = parametrosDeEntrada({ ...ENTRADA_DEFECTO, chats: 20, estratos: ["larga", "cita"] });
    expect(p.estratos).toEqual(["cita", "larga"]);
    expect(consultaDeParametros(p)).toBe("chats=20&mensajesPorChat=120&ventanaDias=90&estratos=cita%2Clarga");
    expect(new URLSearchParams(consultaDeParametros(p)).get("estratos")).toBe("cita,larga");
  });

  it("formato de tokens y barra de tope", () => {
    expect(formatearTokens(850)).toBe("850");
    expect(formatearTokens(1500)).toBe("1.5k");
    expect(formatearTokens(12000)).toBe("12k");
    expect(porcentajeDeTope(50, 200)).toBe(25);
    expect(porcentajeDeTope(900, 200)).toBe(100);
    expect(porcentajeDeTope(5, 0)).toBe(0);
  });
});

describe("panel de análisis — archivos exportados (Paso 5)", () => {
  const f = (name: string, size: number) => ({ name, size });
  it("valida con los mismos límites del servidor antes de subir", () => {
    expect(errorDeArchivos([])).toMatch(/al menos/);
    expect(errorDeArchivos([f("Chat de WhatsApp con Ana.txt", 1000), f("otro.zip", 5 * MB)])).toBeNull();
    expect(errorDeArchivos([f("foto.png", 10)])).toMatch(/no es \.txt ni \.zip/);
    expect(errorDeArchivos([f("a.txt", 0)])).toMatch(/vacío/);
    expect(errorDeArchivos([f("a.txt", 9 * MB)])).toMatch(/8 MB/);
    expect(errorDeArchivos([f("a.zip", 26 * MB)])).toMatch(/25 MB/);
    expect(errorDeArchivos(Array.from({ length: 51 }, (_, i) => f(`${i}.txt`, 10)))).toMatch(/Máximo 50/);
    expect(errorDeArchivos([f("a.zip", 20 * MB), f("b.zip", 20 * MB), f("c.zip", 5 * MB)])).toMatch(/40 MB/);
    expect(errorDeArchivos([f("A.ZIP", 1000)])).toBeNull();
  });

  it("los nombres a excluir: uno por línea, sin vacíos ni repetidos, acotados", () => {
    expect(parsearExcluidos("Ana\n\n  ana \r\nLuis  \n")).toEqual(["Ana", "Luis"]);
    expect(parsearExcluidos("x".repeat(500))[0]).toHaveLength(200);
    expect(parsearExcluidos(Array.from({ length: 300 }, (_, i) => `n${i}`).join("\n"))).toHaveLength(200);
    expect(excluidosCaben(["Ana"])).toBe(true);
    expect(excluidosCaben(Array.from({ length: 100 }, () => "x".repeat(60)))).toBe(false);
  });

  it("la firma cambia si cambia cualquier cosa que afecta la estimación", () => {
    const p = parametrosDeEntrada(ENTRADA_DEFECTO);
    const base = firmaDeExportacion(p, [{ name: "a.txt", size: 1 }], "Casa", []);
    expect(firmaDeExportacion(p, [{ name: "a.txt", size: 1 }], "Casa", [])).toBe(base);
    expect(firmaDeExportacion({ ...p, chats: 10 }, [{ name: "a.txt", size: 1 }], "Casa", [])).not.toBe(base);
    expect(firmaDeExportacion(p, [{ name: "a.txt", size: 2 }], "Casa", [])).not.toBe(base);
    expect(firmaDeExportacion(p, [{ name: "a.txt", size: 1 }], "Otra", [])).not.toBe(base);
    expect(firmaDeExportacion(p, [{ name: "a.txt", size: 1 }], "Casa", ["Ana"])).not.toBe(base);
  });

  it("avisa cuando los estratos elegidos no pueden venir de un chat exportado", () => {
    expect(estratosSinEfecto(["cita", "traspaso"])).toBe(true);
    expect(estratosSinEfecto(["cita", "larga"])).toBe(false);
  });
});

describe("panel de análisis — comparación y estados de las propuestas (Paso 5)", () => {
  it("resume el diff dejando contexto alrededor de los cambios", () => {
    const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const b = a.replace("l10", "L10");
    const tramos = resumirDiff(compararTextos(a, b), 2);
    expect(tramos[0]).toEqual({ tipo: "omitidas", cantidad: 8 });
    expect(tramos.filter((t) => t.tipo === "quitada" || t.tipo === "agregada")).toHaveLength(2);
    expect(tramos[tramos.length - 1]).toEqual({ tipo: "omitidas", cantidad: 7 });
    expect(hayCambios(compararTextos(a, a))).toBe(false);
    expect(resumirDiff(compararTextos(a, a))).toEqual([{ tipo: "omitidas", cantidad: 20 }]);
  });

  it("la vista previa de un bloque coincide con lo que el servidor escribiría", () => {
    const base = "Eres Luna.";
    expect(valorNuevoDe("tono", "Formal", "Cercano")).toBe("Cercano");
    expect(valorNuevoDe("instrucciones", base, "Nuevo texto")).toBe("Nuevo texto");
    expect(valorNuevoDe("calificacion", base, "1. ¿Qué?")).toBe("Eres Luna.\n\n## Preguntas de calificación\n1. ¿Qué?");
  });

  it("grupos y grupo inicial", () => {
    expect(grupoDe("proposed")).toBe("borradores");
    expect(grupoDe("applied")).toBe("aplicadas");
    for (const s of ["reviewed", "dismissed", "reverted"] as const) expect(grupoDe(s)).toBe("cerradas");
    expect(grupoInicial(["applied", "proposed"])).toBe("borradores");
    expect(grupoInicial(["applied", "reverted"])).toBe("todas");
    expect(grupoInicial([])).toBe("todas");
  });
});
