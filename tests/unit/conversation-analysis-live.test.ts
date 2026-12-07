import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Spec 049 contra PostgreSQL REAL (`pnpm test:db`), con el proveedor de IA simulado:
 *  - la selección solo lee conversaciones REALES de WhatsApp de SU organización (nunca `is_test`, nunca otra org,
 *    nunca otro canal) y calcula equipo/cita/traspaso con los orígenes correctos;
 *  - una corrida completa: muestra, mapa por conversación, agregado, informe y propuestas; no guarda chats;
 *    lo que sale al modelo va anonimizado y sin el contenido de automatizaciones/plantillas;
 *  - un fallo del proveedor omite la conversación; con pocas conversaciones no se llama al modelo;
 *  - una corrida activa por organización y el cupo diario; propuestas: aplicar P/R (con tope), tono, saludo;
 *    una sola decisión gana; el aislamiento entre organizaciones.
 * Crea y borra sus propias organizaciones.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

const chatJson = vi.fn();
vi.mock("@/lib/ai", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/ai")>()), chatJson }));
const estadoIaDe = vi.fn(async () => ({ activa: true }));
vi.mock("@/lib/ai/provider", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/ai/provider")>()), estadoIaDe }));

describe.skipIf(!live)("análisis de conversaciones (049)", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let runner: typeof import("@/server/conversation-analysis/runner");
  let seleccion: typeof import("@/server/conversation-analysis/seleccion");
  let propuestas: typeof import("@/server/conversation-analysis/propuestas");
  let queries: typeof import("@/server/conversation-analysis/queries");

  const tag = Date.now().toString(36);
  const orgA = `org_ca_${tag}`;
  const orgB = `org_cb_${tag}`;
  const orgVacia = `org_cv_${tag}`;
  const AHORA = new Date();
  const hace = (h: number) => new Date(AHORA.getTime() - h * 3_600_000);
  let n = 0;

  /** Crea una conversación con sus mensajes. `msgs`: [dirección, origen, texto, horas atrás]. */
  async function conv(
    org: string,
    opts: {
      msgs: [("in" | "out"), string, string, number][];
      isTest?: boolean;
      channel?: "whatsapp" | "instagram";
      handoff?: boolean;
      cita?: boolean;
      nombre?: string;
    }
  ): Promise<string> {
    const k = ++n;
    const ct = `ct_c${k}_${tag}`;
    const cv = `cv_c${k}_${tag}`;
    await db.insert(schema.contact).values({ id: ct, organizationId: org, name: opts.nombre ?? `Cliente ${k}`, waIdentity: `c${k}-${tag}` });
    const ultimo = Math.min(...opts.msgs.map((m) => m[3]));
    await db.insert(schema.conversation).values({
      id: cv,
      organizationId: org,
      contactId: ct,
      isTest: opts.isTest ?? false,
      channel: opts.channel ?? "whatsapp",
      handoffAt: opts.handoff ? hace(5) : null,
      lastMessageAt: hace(ultimo),
    });
    let i = 0;
    for (const [dir, origin, text, h] of opts.msgs) {
      await db.insert(schema.message).values({
        id: `msg_c${k}_${i++}_${tag}`,
        organizationId: org,
        conversationId: cv,
        direction: dir,
        origin: origin as "operator",
        aiGenerated: origin === "ai",
        text,
        status: "sent",
        createdAt: hace(h),
      });
    }
    if (opts.cita) {
      await db.insert(schema.booking).values({
        id: `bk_c${k}_${tag}`,
        organizationId: org,
        kind: "session",
        status: "agendada",
        source: "manual",
        contactId: ct,
        conversationId: cv,
        scheduledAt: hace(-48 - k),
        durationMinutes: 30,
      });
    }
    return cv;
  }

  /** Una conversación que termina en cita con el equipo atendiendo. */
  const conCita = (org: string, nombre?: string) =>
    conv(org, {
      cita: true,
      nombre,
      msgs: [
        ["in", "operator", `Hola soy ${nombre ?? "Ana"}, mi correo es ana@mail.com`, 80],
        ["out", "automation", "Mensaje automático secreto de promo", 79],
        ["out", "operator", "Hola, ¿para qué día lo quieres? Escríbeme al 987654321", 78],
        ["in", "operator", "El jueves", 77],
        ["out", "manual", "Listo, quedó agendado", 76],
      ],
    });

  const MAPA_OK = {
    ok: true,
    data: {
      intencion: "agendar",
      resultado: "cita_agendada",
      fricciones: [{ tipo: "precio", detalle: "preguntó el precio" }],
      estilo: { tratamiento: "tu", emojis: "pocos", largo: "corto", saludo: "Hola, buen día", despedida: "Quedamos", muletillas: ["listo"] },
      cierre: { mensajesHastaHorario: 2, ofreceHorarios: "abierta", datosPedidos: ["día"], confirmacion: "Listo, quedó agendado" },
    },
    raw: "{}",
    meta: { source: "org", model: "m", tokensIn: 100, tokensOut: 50, estimated: false, attempts: 1 },
  };
  const INFORME_OK = {
    ok: true,
    data: {
      estilo: { resumen: "Cercano, de tú.", tratamiento: "tú", frasesTipo: ["Hola, buen día"] },
      cierre: { resumen: "Piden el día y confirman.", patron: ["Saluda", "Pregunta el día", "Confirma"], diferenciasConIa: [] },
      propuestas: [
        { tipo: "kb_qa", titulo: "Precio del corte", motivo: "Lo preguntan", conversaciones: 99, pregunta: "¿Cuánto cuesta el corte?", respuesta: "S/ 50" },
        { tipo: "tono", titulo: "Tono cercano", motivo: "Así habla el equipo", conversaciones: 5, texto: "Cercano y de tú." },
        { tipo: "saludo", titulo: "Saludo", motivo: "m", conversaciones: 5, texto: "Hola, buen día, ¿en qué te ayudo?" },
        { tipo: "regla_agenda", titulo: "Ofrecer horarios", motivo: "m", conversaciones: 4, texto: "Ofrece dos horarios." },
      ],
    },
    raw: "{}",
    meta: { source: "org", model: "m", tokensIn: 400, tokensOut: 300, estimated: false, attempts: 1 },
  };

  const respondeModelo = () =>
    chatJson.mockImplementation(async (_s: unknown, messages: { role: string; content: string }[]) =>
      messages[0]!.content.includes("consultor") ? INFORME_OK : MAPA_OK
    );

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    runner = await import("@/server/conversation-analysis/runner");
    seleccion = await import("@/server/conversation-analysis/seleccion");
    propuestas = await import("@/server/conversation-analysis/propuestas");
    queries = await import("@/server/conversation-analysis/queries");
    for (const [id, nm] of [[orgA, "A"], [orgB, "B"], [orgVacia, "V"]] as const) {
      await db.insert(schema.organization).values({ id, name: `Análisis ${nm} ${tag}`, slug: `an-${nm}-${tag}` });
    }
    await db.insert(schema.agentProfile).values({ id: `ap_ca_${tag}`, organizationId: orgA, name: "Ana", enabled: true, tone: "Formal" });
    // Org A: 6 con cita, 2 traspasos, 1 abandono, 1 larga, y ruido que NO debe entrar.
    for (let i = 0; i < 6; i++) await conCita(orgA, i === 0 ? "María López" : undefined);
    for (let i = 0; i < 2; i++) {
      await conv(orgA, { handoff: true, msgs: [["in", "operator", "queja", 50], ["out", "operator", "lo reviso", 49]] });
    }
    await conv(orgA, { msgs: [["in", "operator", "precio?", 90], ["out", "operator", "S/ 50", 70]] }); // abandono
    await conv(orgA, {
      msgs: [
        ["in", "operator", "hola", 100],
        ["out", "operator", "hola", 99],
        ...Array.from({ length: 20 }, (_, i) => ["in", "operator", `dato ${i}`, 98 - i] as ["in", string, string, number]),
      ],
    }); // larga (el cliente tuvo la última palabra)
    await conv(orgA, { isTest: true, msgs: [["in", "operator", "lab", 10], ["out", "operator", "lab", 9]] });
    await conv(orgA, { channel: "instagram", msgs: [["in", "operator", "ig", 10], ["out", "operator", "ig", 9]] });
    await conv(orgA, { msgs: [["in", "operator", "solo cliente", 10]] });
    await conv(orgA, { msgs: [["in", "operator", "hola", 20], ["out", "automation", "promo", 19], ["out", "ai", "respuesta ia", 18]] });
    // Org B: no debe aparecer jamás en A.
    for (let i = 0; i < 3; i++) await conCita(orgB);
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of [orgA, orgB, orgVacia]) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  beforeEach(() => {
    chatJson.mockReset();
    estadoIaDe.mockReset();
    estadoIaDe.mockResolvedValue({ activa: true });
  });

  const esperar = async (runId: string, org: string) => {
    await runner.ejecutarAnalisis(runId, org);
    return (await queries.obtenerCorrida(org, runId))!;
  };

  it("selección: solo reales de WhatsApp de la organización, con equipo/cita/traspaso bien contados", async () => {
    const c = await seleccion.listarCandidatas(orgA, AHORA);
    expect(c).toHaveLength(12); // 6 cita + 2 traspaso + abandono + larga + 2 sin equipo (se filtran en el muestreo)
    expect(c.every((x) => !x.isTest && x.channel === "whatsapp")).toBe(true);
    const cita = c.filter((x) => x.tieneCita);
    expect(cita).toHaveLength(6);
    expect(cita[0]).toMatchObject({ mensajesCliente: 2, mensajesEquipo: 2, mensajes: 5 });
    expect(c.filter((x) => x.traspaso)).toHaveLength(2);
    // La que solo tiene automatización + IA no cuenta como atención del equipo.
    const soloAuto = c.find((x) => x.mensajes === 3)!;
    expect(soloAuto.mensajesEquipo).toBe(0);
    const { elegirMuestra } = await import("@/lib/conversation-analysis/muestreo");
    const m = elegirMuestra(c, { semilla: "t", ahora: AHORA });
    expect(m.disponibles).toEqual({ cita: 6, traspaso: 2, abandono: 1, larga: 1 });
    expect(m.elegidas).toHaveLength(10);
  });

  it("la estimación no llama al modelo", async () => {
    const e = await runner.estimarAnalisis(orgA, AHORA);
    expect(e.seleccionadas).toBe(10);
    expect(e.suficiente).toBe(true);
    expect(chatJson).not.toHaveBeenCalled();
    expect((await runner.estimarAnalisis(orgVacia, AHORA)).suficiente).toBe(false);
  });

  it("los mensajes cargados son de SU organización: una conversación ajena devuelve null", async () => {
    const c = await seleccion.listarCandidatas(orgB, AHORA);
    expect(await seleccion.cargarMensajes(orgA, c[0]!.id)).toBeNull();
    expect((await seleccion.cargarMensajes(orgB, c[0]!.id))!.mensajes).toHaveLength(5);
  });

  it("corrida completa: analiza, agrega, redacta, guarda propuestas y NO guarda chats", async () => {
    respondeModelo();
    const runId = await runner.crearCorrida(orgA, "usr_1", AHORA);
    const { run, propuestas: ps } = await esperar(runId, orgA);

    expect(run.status).toBe("done");
    expect(run).toMatchObject({ selected: 10, analyzed: 10, skipped: 0, tokensIn: 10 * 100 + 400, tokensOut: 10 * 50 + 300 });
    const rep = run.report as { agregado: { analizadas: number; fricciones: { tipo: string; conversaciones: number }[] }; estilo: { resumen: string } };
    expect(rep.agregado.analizadas).toBe(10);
    expect(rep.agregado.fricciones[0]).toMatchObject({ tipo: "precio", conversaciones: 10 });
    expect(rep.estilo.resumen).toBe("Cercano, de tú.");
    expect(ps.map((p) => p.kind).sort()).toEqual(["kb_qa", "regla_agenda", "saludo", "tono"]);
    // La evidencia inventada (99) se acota a lo analizado.
    expect(ps.find((p) => p.kind === "kb_qa")!.evidenceCount).toBe(10);
    expect(ps.every((p) => p.status === "proposed")).toBe(true);

    // Lo que SALIÓ al modelo: anonimizado, sin automatizaciones y sin la configuración en las llamadas de mapa.
    const mapas = chatJson.mock.calls.filter((c) => !(c[1] as { content: string }[])[0]!.content.includes("consultor"));
    expect(mapas).toHaveLength(10);
    const salida = mapas.map((c) => (c[1] as { content: string }[])[1]!.content).join("\n");
    expect(salida).not.toMatch(/ana@mail\.com|987654321|María|López|secreto de promo/);
    expect(salida).toContain("[correo]");
    expect(salida).toContain("[número]");
    expect(salida).toContain("Automático: [mensaje automático]");
    expect(salida).toContain("Equipo: Hola, ¿para qué día lo quieres?");
    // Se mide bajo ai_analysis y con tope de tokens, con la llave de la organización.
    for (const c of chatJson.mock.calls) {
      expect(c[2]).toMatchObject({ judge: true, organizationId: orgA, usage: { service: "ai_analysis", refId: runId } });
      expect(c[2].maxTokens).toBeGreaterThan(0);
    }
    // El informe recibe el agregado y la configuración actual, nunca un chat.
    const informe = chatJson.mock.calls.find((c) => (c[1] as { content: string }[])[0]!.content.includes("consultor"))!;
    const userInforme = (informe[1] as { content: string }[])[1]!.content;
    expect(userInforme).toContain("Tono: Formal");
    expect(userInforme).not.toMatch(/Cliente:|Equipo:/);
    // En la base no quedó ningún dato personal ni texto de los chats (solo lo que el modelo resumió del estilo).
    expect(JSON.stringify(run)).not.toMatch(/ana@mail|987654321|Mensaje automático secreto|El jueves/);
  });

  it("un fallo del proveedor omite esa conversación; la corrida sigue", async () => {
    let k = 0;
    chatJson.mockImplementation(async (_s: unknown, messages: { content: string }[]) => {
      if (messages[0]!.content.includes("consultor")) return INFORME_OK;
      return k++ < 2 ? { ok: false, error: "provider_error", detail: "x", transient: true } : MAPA_OK;
    });
    const runId = await runner.crearCorrida(orgA, "usr_1", new Date(AHORA.getTime() + 2000));
    const { run } = await esperar(runId, orgA);
    expect(run.status).toBe("done");
    expect(run).toMatchObject({ analyzed: 8, skipped: 2 });
  });

  it("con pocas conversaciones NO llama al modelo y termina con un código claro", async () => {
    await db.insert(schema.agentProfile).values({ id: `ap_cv_${tag}`, organizationId: orgVacia, name: "V", enabled: true });
    const runId = await runner.crearCorrida(orgVacia, "usr_1", AHORA);
    const { run } = await esperar(runId, orgVacia);
    expect(run).toMatchObject({ status: "failed", error: "pocas_conversaciones" });
    expect(chatJson).not.toHaveBeenCalled();
  });

  it("sin proveedor de IA no se crea la corrida", async () => {
    estadoIaDe.mockResolvedValue({ activa: false });
    await expect(runner.crearCorrida(orgB, "usr_1", AHORA)).rejects.toBeInstanceOf(runner.IaNoConfiguradaError);
  });

  it("una sola corrida activa por organización y cupo diario", async () => {
    const t0 = new Date(AHORA.getTime() + 10_000);
    await runner.crearCorrida(orgB, "usr_1", t0); // queda `running`
    await expect(runner.crearCorrida(orgB, "usr_1", t0)).rejects.toBeInstanceOf(runner.AnalisisConflictError);
    // Cerrar y llenar el cupo (3 por día).
    const r = schema.conversationAnalysisRun;
    await db.update(r).set({ status: "failed", error: "x" }).where(eq(r.organizationId, orgB));
    await runner.crearCorrida(orgB, "usr_1", t0);
    await db.update(r).set({ status: "failed", error: "x" }).where(eq(r.organizationId, orgB));
    await runner.crearCorrida(orgB, "usr_1", t0);
    await db.update(r).set({ status: "failed", error: "x" }).where(eq(r.organizationId, orgB));
    await expect(runner.crearCorrida(orgB, "usr_1", t0)).rejects.toBeInstanceOf(runner.AnalisisLimitError);
  });

  it("limpiar: borra lo caducado y marca como interrumpida la corrida perdida", async () => {
    const r = schema.conversationAnalysisRun;
    const viejo = `can_old_${tag}`;
    await db.insert(r).values({ id: viejo, organizationId: orgVacia, status: "done", params: {}, expiresAt: hace(1), startedAt: hace(24 * 100) });
    const perdida = `can_lost_${tag}`;
    await db.insert(r).values({ id: perdida, organizationId: orgVacia, status: "running", params: {}, expiresAt: hace(-100), startedAt: hace(5) });
    await runner.limpiarCorridas(orgVacia);
    expect(await queries.obtenerCorrida(orgVacia, viejo)).toBeNull();
    expect((await queries.obtenerCorrida(orgVacia, perdida))!.run).toMatchObject({ status: "failed", error: "interrumpida" });
  });

  it("aislamiento: la corrida y sus propuestas de A no se ven ni se borran desde B", async () => {
    const r = schema.conversationAnalysisRun;
    const [runA] = await db.select().from(r).where(eq(r.organizationId, orgA));
    expect(await queries.obtenerCorrida(orgB, runA!.id)).toBeNull();
    expect(await queries.borrarCorrida(orgB, runA!.id)).toBe(false);
    const [prop] = await db.select().from(schema.conversationAnalysisProposal).where(eq(schema.conversationAnalysisProposal.organizationId, orgA));
    expect(await propuestas.decidirPropuesta(orgB, "usr_b", prop!.id, { accion: "descartar" })).toEqual({ ok: false, error: "not_found" });
  });

  describe("propuestas", () => {
    const delTipo = async (kind: string) => {
      const p = schema.conversationAnalysisProposal;
      const filas = await db.select().from(p).where(eq(p.organizationId, orgA));
      return filas.find((x) => x.kind === kind && x.status === "proposed")!;
    };

    it("aplicar P/R crea la entrada de la base de conocimiento (con el texto editado) y se decide una sola vez", async () => {
      const p = await delTipo("kb_qa");
      const r1 = await propuestas.decidirPropuesta(orgA, "usr_1", p.id, { accion: "aplicar", respuesta: "S/ 55 con lavado" });
      expect(r1).toMatchObject({ ok: true, estado: "applied" });
      const [kb] = await db.select().from(schema.kbEntry).where(eq(schema.kbEntry.id, (r1 as { kbEntryId: string }).kbEntryId));
      expect(kb).toMatchObject({ organizationId: orgA, kind: "qa", question: "¿Cuánto cuesta el corte?", answer: "S/ 55 con lavado" });
      expect(await propuestas.decidirPropuesta(orgA, "usr_1", p.id, { accion: "aplicar" })).toEqual({ ok: false, error: "ya_decidida" });
      expect(await propuestas.decidirPropuesta(orgA, "usr_1", p.id, { accion: "descartar" })).toEqual({ ok: false, error: "ya_decidida" });
      const [despues] = await db.select().from(schema.conversationAnalysisProposal).where(eq(schema.conversationAnalysisProposal.id, p.id));
      expect(despues).toMatchObject({ status: "applied", decidedBy: "usr_1", appliedKbEntryId: kb!.id });
    });

    it("aplicar tono y saludo reemplaza el valor del perfil; fuera de límite no cambia nada", async () => {
      const tono = await delTipo("tono");
      expect(await propuestas.decidirPropuesta(orgA, "usr_1", tono.id, { accion: "aplicar", texto: "x".repeat(600) })).toMatchObject({ ok: false, error: "invalido" });
      expect((await delTipo("tono")).status).toBe("proposed");
      expect(await propuestas.decidirPropuesta(orgA, "usr_1", tono.id, { accion: "aplicar", texto: "Cercano, de tú." })).toMatchObject({ ok: true, estado: "applied" });
      const saludo = await delTipo("saludo");
      expect(await propuestas.decidirPropuesta(orgA, "usr_1", saludo.id, { accion: "aplicar" })).toMatchObject({ ok: true });
      const [perfil] = await db.select().from(schema.agentProfile).where(eq(schema.agentProfile.organizationId, orgA));
      expect(perfil).toMatchObject({ tone: "Cercano, de tú.", greeting: "Hola, buen día, ¿en qué te ayudo?" });
    });

    it("las reglas de escalado y agenda NO se aplican solas: solo se marcan como revisadas", async () => {
      const regla = await delTipo("regla_agenda");
      expect(await propuestas.decidirPropuesta(orgA, "usr_1", regla.id, { accion: "aplicar" })).toEqual({ ok: false, error: "no_aplicable" });
      expect(await propuestas.decidirPropuesta(orgA, "usr_1", regla.id, { accion: "revisada" })).toEqual({ ok: true, estado: "reviewed" });
      const [perfil] = await db.select().from(schema.agentProfile).where(eq(schema.agentProfile.organizationId, orgA));
      expect(perfil!.escalationRules).toBeNull();
    });

    it("borrar la corrida borra sus propuestas", async () => {
      const r = schema.conversationAnalysisRun;
      const [runA] = await db.select().from(r).where(eq(r.organizationId, orgA));
      expect(await queries.borrarCorrida(orgA, runA!.id)).toBe(true);
      const restantes = await db.select().from(schema.conversationAnalysisProposal).where(eq(schema.conversationAnalysisProposal.runId, runA!.id));
      expect(restantes).toHaveLength(0);
    });
  });
});
