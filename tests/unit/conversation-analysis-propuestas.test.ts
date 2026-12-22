import { describe, expect, it } from "vitest";
import {
  compararTextos,
  mezclarBloque,
  renderCalificacion,
  renderContexto,
  renderObjeciones,
  traeDatosNuevos,
  TITULO_BLOQUE,
} from "@/lib/conversation-analysis/bloques";
import { normalizarPropuestas, payloadDePropuesta, PROPUESTAS_APLICABLES, TIPOS_PROPUESTA } from "@/lib/conversation-analysis/esquemas";
import { promptInforme } from "@/lib/conversation-analysis/prompts";
import { agregarMapas } from "@/lib/conversation-analysis/agregar";

const BASE = "Eres el asistente de Casa Luna. Atiende con calidez.\nTeléfono de la tienda: +51 999 888 777.";

describe("bloques de instrucciones (Paso 4)", () => {
  it("agrega un bloque al final sin tocar el resto", () => {
    const r = mezclarBloque(BASE, TITULO_BLOQUE.calificacion, renderCalificacion(["¿Qué servicio buscas?", "¿Qué día te acomoda?"]));
    expect(r.startsWith(BASE)).toBe(true);
    expect(r).toContain("## Preguntas de calificación\n1. ¿Qué servicio buscas?\n2. ¿Qué día te acomoda?");
  });

  it("reemplaza solo su bloque si ya existe y respeta los demás", () => {
    const con = [BASE, "", "## Preguntas de calificación", "1. vieja", "", "## Otro bloque", "no tocar"].join("\n");
    const r = mezclarBloque(con, TITULO_BLOQUE.calificacion, "1. nueva");
    expect(r).toContain("## Preguntas de calificación\n1. nueva");
    expect(r).not.toContain("1. vieja");
    expect(r).toContain("## Otro bloque\nno tocar");
    expect(r.startsWith(BASE)).toBe(true);
  });

  it("con instrucciones vacías devuelve solo el bloque; aplicar dos veces es idempotente", () => {
    const una = mezclarBloque(null, TITULO_BLOQUE.contexto, "- x");
    expect(una).toBe("## Contexto de la conversación\n- x");
    expect(mezclarBloque(una, TITULO_BLOQUE.contexto, "- x")).toBe(una);
  });

  it("renderiza objeciones y contexto", () => {
    expect(renderObjeciones([{ objecion: "Es caro", respuesta: "Incluye todo" }])).toBe("- Si el cliente dice «Es caro»: Incluye todo");
    expect(renderContexto(["su nombre"], ["el servicio ya elegido"])).toContain("No vuelvas a preguntar");
    expect(renderContexto(["su nombre"], [])).not.toContain("No vuelvas");
  });

  it("detecta datos nuevos pero tolera los que el negocio ya tenía", () => {
    expect(traeDatosNuevos(`${BASE}\nEscríbenos a hola@casaluna.pe`, BASE)).toBe(true);
    expect(traeDatosNuevos(`${BASE}\nMás info en https://x.pe/promo`, BASE)).toBe(true);
    expect(traeDatosNuevos(`${BASE}\nLlama al 987654321`, BASE)).toBe(true);
    expect(traeDatosNuevos(`${BASE}\nSé breve.`, BASE)).toBe(false);
  });

  it("compara por líneas", () => {
    const d = compararTextos("a\nb\nc", "a\nB\nc\nd");
    expect(d.filter((x) => x.tipo === "quitada").map((x) => x.texto)).toEqual(["b"]);
    expect(d.filter((x) => x.tipo === "agregada").map((x) => x.texto)).toEqual(["B", "d"]);
    expect(d.filter((x) => x.tipo === "igual").map((x) => x.texto)).toEqual(["a", "c"]);
    expect(compararTextos(null, "x")).toEqual([{ tipo: "agregada", texto: "x" }]);
  });
});

describe("normalizarPropuestas — tipos nuevos (Paso 4)", () => {
  const ctx = { instrucciones: BASE };

  it("catálogo: los tipos nuevos existen y son aplicables; las reglas siguen siendo solo revisables", () => {
    for (const t of ["instrucciones", "calificacion", "objeciones", "contexto"] as const) {
      expect(TIPOS_PROPUESTA).toContain(t);
      expect(PROPUESTAS_APLICABLES).toContain(t);
    }
    expect(PROPUESTAS_APLICABLES).not.toContain("regla_escalado");
    expect(PROPUESTAS_APLICABLES).not.toContain("regla_agenda");
  });

  it("instrucciones: conserva el texto tal cual (teléfono incluido) y guarda la base", () => {
    const texto = `${BASE}\nPregunta siempre el servicio antes de ofrecer horario.`;
    const [p] = normalizarPropuestas([{ tipo: "instrucciones", titulo: "Pedir servicio primero", texto, conversaciones: 12 }], 20, ctx);
    expect(p?.texto).toBe(texto);
    expect(p?.base).toBe(BASE);
    expect(payloadDePropuesta(p!)).toMatchObject({ texto, base: BASE });
  });

  it("instrucciones: descarta sin cambios, con datos nuevos, recortes drásticos y una segunda propuesta", () => {
    const mk = (texto: string, titulo = "t") => ({ tipo: "instrucciones", titulo, texto, conversaciones: 3 });
    expect(normalizarPropuestas([mk(BASE)], 10, ctx)).toEqual([]);
    expect(normalizarPropuestas([mk(`${BASE}\nEscribe a nuevo@correo.com`)], 10, ctx)).toEqual([]);
    expect(normalizarPropuestas([mk("Hola.")], 10, ctx)).toEqual([]);
    const dos = normalizarPropuestas([mk(`${BASE}\nUna.`, "a"), mk(`${BASE}\nOtra.`, "b")], 10, ctx);
    expect(dos).toHaveLength(1);
    expect(normalizarPropuestas([mk("x".repeat(6001))], 10, ctx)).toEqual([]);
  });

  it("calificacion: arma el texto en el código, ordenado y anonimizado", () => {
    const [p] = normalizarPropuestas(
      [{ tipo: "calificacion", titulo: "Calificar", preguntas: ["¿Qué servicio quieres?", " ", "¿Para qué día? Escríbeme a ana@x.com"], conversaciones: 99 }],
      8,
      ctx
    );
    expect(p?.conversaciones).toBe(8);
    expect(p?.preguntas).toHaveLength(2);
    expect(p?.texto).toMatch(/^1\. ¿Qué servicio quieres\?\n2\. /);
    expect(p?.texto).not.toContain("ana@x.com");
  });

  it("objeciones y contexto: validan su estructura y descartan lo vacío", () => {
    const r = normalizarPropuestas(
      [
        { tipo: "objeciones", titulo: "Precio", objeciones: [{ objecion: "Es caro", respuesta: "Incluye [COMPLETAR: detalle]" }, { objecion: "", respuesta: "x" }, "basura"] },
        { tipo: "objeciones", titulo: "Vacía", objeciones: [] },
        { tipo: "contexto", titulo: "Recordar", recordar: ["su servicio"], noRepreguntar: ["el día"] },
        { tipo: "contexto", titulo: "Nada", recordar: [], noRepreguntar: [] },
        { tipo: "calificacion", titulo: "Sin preguntas", preguntas: [] },
      ],
      10,
      ctx
    );
    expect(r.map((x) => x.tipo)).toEqual(["objeciones", "contexto"]);
    expect(r[0]?.objeciones).toEqual([{ objecion: "Es caro", respuesta: "Incluye [COMPLETAR: detalle]" }]);
    expect(r[1]?.texto).toContain("Recuerda durante toda la conversación");
  });

  it("los tipos existentes siguen igual (kb_qa, tono, saludo, reglas)", () => {
    const r = normalizarPropuestas(
      [
        { tipo: "kb_qa", titulo: "Horario", pregunta: "¿Horario?", respuesta: "9 a 6" },
        { tipo: "tono", titulo: "Tono", texto: "Cercano" },
        { tipo: "saludo", titulo: "Saludo", texto: "Hola" },
        { tipo: "regla_escalado", titulo: "Escalar", texto: "Pasa a una persona si pide reclamo" },
        { tipo: "regla_agenda", titulo: "Agenda", texto: "Ofrece dos horarios" },
      ],
      10
    );
    expect(r.map((x) => x.tipo)).toEqual(["kb_qa", "tono", "saludo", "regla_escalado", "regla_agenda"]);
    expect(payloadDePropuesta(r[0]!)).toEqual({ pregunta: "¿Horario?", respuesta: "9 a 6" });
    expect(payloadDePropuesta(r[1]!)).toEqual({ texto: "Cercano" });
  });
});

describe("promptInforme — Paso 4", () => {
  const agregado = agregarMapas([]);
  const base = { tono: null, saludo: null, reglasEscalado: null, preguntasKb: [], catalogo: [] };

  it("incluye las instrucciones actuales y describe los tipos nuevos", () => {
    const { system, user } = promptInforme({ agregado, config: { ...base, instrucciones: BASE } });
    for (const t of ["instrucciones", "calificacion", "objeciones", "contexto"]) expect(system).toContain(`"${t}"`);
    expect(user).toContain("Casa Luna");
  });

  it("no pide reescribir instrucciones vacías o demasiado largas", () => {
    expect(promptInforme({ agregado, config: { ...base, instrucciones: null } }).user).toContain("(vacías)");
    expect(promptInforme({ agregado, config: { ...base, instrucciones: "x".repeat(7000) } }).user).toContain("(instrucciones demasiado largas)");
  });
});
