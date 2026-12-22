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

const PARAMS_BASE = { chats: 40, mensajesPorChat: 120, ventanaDias: 90, estratos: ["cita", "traspaso", "abandono", "larga"] as ("cita" | "traspaso" | "abandono" | "larga")[] };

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
  const orgI = `org_ci_${tag}`;
  const orgX = `org_cx_${tag}`;
  const orgV = `org_cw_${tag}`;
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
      identidad?: string;
      phone?: string;
      waUserId?: string;
    }
  ): Promise<string> {
    const k = ++n;
    const ct = `ct_c${k}_${tag}`;
    const cv = `cv_c${k}_${tag}`;
    await db.insert(schema.contact).values({ id: ct, organizationId: org, name: opts.nombre ?? `Cliente ${k}`, waIdentity: opts.identidad ?? `c${k}-${tag}`, phone: opts.phone ?? null, waUserId: opts.waUserId ?? null });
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
    for (const [id, nm] of [[orgA, "A"], [orgB, "B"], [orgVacia, "V"], [orgI, "I"], [orgX, "X"], [orgV, "W"]] as const) {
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
    for (const id of [orgA, orgB, orgVacia, orgI, orgX, orgV]) await db.delete(schema.organization).where(eq(schema.organization.id, id));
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
    const { candidatas: c, excluidasIgnoradas } = await seleccion.listarCandidatas(orgA, AHORA);
    expect(excluidasIgnoradas).toBe(0); // sin lista de ignorados no se excluye nada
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

  describe("números ignorados (Paso 1)", () => {
    const SECRETO = "SECRETO-IGNORADO";
    const ids: Record<string, string> = {};
    const ignorar = (org: string, key: string, sufijo: string) =>
      db.insert(schema.ignoredNumber).values({ id: `ign_${sufijo}_${tag}`, organizationId: org, channel: "whatsapp", key });
    const chat = (extra: Omit<Parameters<typeof conv>[1], "msgs" | "cita">) =>
      conv(orgI, {
        ...extra,
        cita: true,
        msgs: [
          ["in", "operator", `hola ${SECRETO}`, 80],
          ["out", "operator", "te ayudo", 78],
          ["in", "operator", "el jueves", 77],
          ["out", "manual", "listo", 76],
        ],
      });

    beforeAll(async () => {
      await db.insert(schema.agentProfile).values({ id: `ap_ci_${tag}`, organizationId: orgI, name: "I", enabled: true });
      await ignorar(orgI, "51987654321", "tel");
      await ignorar(orgI, "525512345678", "mx");
      await ignorar(orgI, "bsuid:abc123", "bs");
      await ignorar(orgB, "51911111111", "otraorg"); // lo ignora OTRA organización: no debe afectar a orgI
      // Ignorados por: identidad, teléfono guardado con formato libre, 521 de México, BSUID.
      ids.porIdentidad = await chat({ identidad: "51987654321" });
      ids.porTelefono = await chat({ identidad: "x-tel", phone: "+51 987 654 321" });
      ids.porMexico = await chat({ identidad: "5215512345678" });
      ids.porBsuid = await chat({ identidad: "bsuid:abc123" });
      // Legítimos (uno comparte número con una lista AJENA y otro tiene un número casi igual).
      ids.legitimoOtraOrg = await chat({ identidad: "51911111111" });
      ids.casiIgual = await chat({ identidad: "51987654322" });
      for (let i = 0; i < 4; i++) await chat({});
      // Ruido que sigue filtrado por lo suyo, aunque su número esté ignorado: no cuenta como «excluido».
      await chat({ identidad: "ruido-test", phone: "51987654321", isTest: true });
      await chat({ identidad: "ruido-ig", phone: "51987654321", channel: "instagram" });
    });

    it("excluye los chats de números ignorados (identidad, teléfono, 521→52, BSUID) y cuenta cuántos", async () => {
      const { candidatas, excluidasIgnoradas } = await seleccion.listarCandidatas(orgI, AHORA);
      expect(excluidasIgnoradas).toBe(4);
      expect(candidatas).toHaveLength(6); // 2 legítimos con número parecido + 4 normales
      const ignorados = [ids.porIdentidad, ids.porTelefono, ids.porMexico, ids.porBsuid];
      expect(candidatas.some((x) => ignorados.includes(x.id))).toBe(false);
      expect(candidatas.some((x) => x.id === ids.legitimoOtraOrg)).toBe(true); // la lista de otra org no cuenta
      expect(candidatas.some((x) => x.id === ids.casiIgual)).toBe(true);
      // Los demás filtros siguen igual: nada de pruebas ni de otros canales.
      expect(candidatas.every((x) => !x.isTest && x.channel === "whatsapp")).toBe(true);
    });

    it("la estimación y la muestra no incluyen ignorados y reportan el conteo", async () => {
      const e = await runner.estimarAnalisis(orgI, AHORA);
      expect(e.excluidasIgnoradas).toBe(4);
      expect(e.seleccionadas).toBe(6);
      expect(chatJson).not.toHaveBeenCalled();
    });

    it("quitar un número de la lista surte efecto de inmediato (no queda estado copiado)", async () => {
      await db.delete(schema.ignoredNumber).where(eq(schema.ignoredNumber.id, `ign_bs_${tag}`));
      const { candidatas, excluidasIgnoradas } = await seleccion.listarCandidatas(orgI, AHORA);
      expect(excluidasIgnoradas).toBe(3);
      expect(candidatas.some((x) => x.id === ids.porBsuid)).toBe(true);
      await ignorar(orgI, "bsuid:abc123", "bs");
    });

    it("segunda barrera: cargarMensajes no entrega el chat de un número ignorado", async () => {
      for (const id of [ids.porIdentidad, ids.porTelefono, ids.porMexico, ids.porBsuid]) {
        expect(await seleccion.cargarMensajes(orgI, id!)).toBeNull();
      }
      expect((await seleccion.cargarMensajes(orgI, ids.casiIgual!))!.mensajes).toHaveLength(4);
      // Un número que se ignora DESPUÉS de elegir la muestra tampoco se carga.
      await ignorar(orgI, "51987654322", "tarde");
      expect(await seleccion.cargarMensajes(orgI, ids.casiIgual!)).toBeNull();
      await db.delete(schema.ignoredNumber).where(eq(schema.ignoredNumber.id, `ign_tarde_${tag}`));
    });

    it("la corrida no manda al modelo nada de un ignorado, guarda el conteo y no guarda chats", async () => {
      respondeModelo();
      const runId = await runner.crearCorrida(orgI, "usr_1", AHORA);
      const { run } = await esperar(runId, orgI);
      expect(run.status).toBe("done");
      expect(run).toMatchObject({ selected: 6, analyzed: 6 });
      expect((run.strata as { excluidasIgnoradas: number }).excluidasIgnoradas).toBe(4);
      const mapas = chatJson.mock.calls.filter((c) => !(c[1] as { content: string }[])[0]!.content.includes("consultor"));
      expect(mapas).toHaveLength(6);
      // Los chats legítimos usan el mismo texto, así que el control es el CONTEO de hilos: 6, ninguno de los 4 ignorados.
      expect(JSON.stringify(run)).not.toContain(SECRETO);
    });
  });

  describe("parámetros elegibles (Paso 2)", () => {
    let largaA: string;
    const base = { chats: 10, mensajesPorChat: 30, ventanaDias: 90, estratos: ["cita"] as ("cita" | "traspaso" | "abandono" | "larga")[] };

    beforeAll(async () => {
      // Una conversación con cita de hace 40 días (dentro de 90, fuera de 30) en la organización con ignorados.
      await conv(orgI, {
        cita: true,
        msgs: [["in", "operator", "hola", 960], ["out", "operator", "te ayudo", 959], ["in", "operator", "ok", 958], ["out", "manual", "listo", 957]],
      });
      largaA = (await seleccion.listarCandidatas(orgA, AHORA)).candidatas.find((x) => x.mensajes === 22)!.id;
    });

    it("la ventana en días acota las candidatas; el conteo de ignorados se conserva", async () => {
      const corta = await seleccion.listarCandidatas(orgI, AHORA, 30);
      const larga = await seleccion.listarCandidatas(orgI, AHORA, 90);
      expect(larga.candidatas.length - corta.candidatas.length).toBe(1);
      expect(corta.excluidasIgnoradas).toBe(4);
      expect(larga.excluidasIgnoradas).toBe(4);
    });

    it("mensajes por chat: se leen los MÁS RECIENTES y nunca más del tope duro", async () => {
      const todos = await seleccion.cargarMensajes(orgA, largaA);
      expect(todos!.mensajes).toHaveLength(22);
      const ultimos = await seleccion.cargarMensajes(orgA, largaA, 10);
      expect(ultimos!.mensajes).toHaveLength(10);
      const t = (x: { createdAt: Date }) => x.createdAt.getTime();
      expect(Math.min(...ultimos!.mensajes.map(t))).toBe(Math.min(...todos!.mensajes.slice(-10).map(t)));
      expect((await seleccion.cargarMensajes(orgA, largaA, 100_000))!.mensajes).toHaveLength(22);
    });

    it("estimación y corrida usan los MISMOS parámetros: misma muestra por estrato y mismos excluidos", async () => {
      const est = await runner.estimarAnalisis(orgI, AHORA, base);
      expect(est).toMatchObject({ parametros: base, maxConversaciones: 10, mensajesPorChat: 30, ventanaDias: 90, excluidasIgnoradas: 4, seleccionadas: 7 });
      expect(est.porEstrato).toEqual({ cita: 7, traspaso: 0, abandono: 0, larga: 0 });
      expect(est.tokensEstimados.entrada).toBeLessThanOrEqual(est.topeTokens.entrada);
      expect(est.tokensEstimados.salida).toBeLessThanOrEqual(est.topeTokens.salida);

      respondeModelo();
      const runId = await runner.crearCorrida(orgI, "usr_1", new Date(AHORA.getTime() + 30_000), base);
      const { run } = await esperar(runId, orgI);
      expect(run.status).toBe("done");
      expect(run.params).toMatchObject({ ...base, semilla: runId });
      expect(run.selected).toBe(est.seleccionadas);
      expect(run.strata).toMatchObject({ porEstrato: est.porEstrato, excluidasIgnoradas: est.excluidasIgnoradas });
    });

    it("el tope de chats y los estratos elegidos mandan sobre la muestra", async () => {
      const dos = await runner.estimarAnalisis(orgI, AHORA, { ...base, chats: 10, estratos: ["cita"] });
      expect(dos.seleccionadas).toBe(7);
      // Sin ningún estrato disponible de los elegidos: no hay muestra y no se llama al modelo.
      const sin = await runner.estimarAnalisis(orgI, AHORA, { ...base, estratos: ["traspaso"] });
      expect(sin).toMatchObject({ seleccionadas: 0, suficiente: false, excluidasIgnoradas: 4 });
      chatJson.mockReset();
      const runId = await runner.crearCorrida(orgI, "usr_1", new Date(AHORA.getTime() + 40_000), { ...base, estratos: ["traspaso"] });
      const { run } = await esperar(runId, orgI);
      expect(run).toMatchObject({ status: "failed", error: "pocas_conversaciones", selected: 0 });
      expect(chatJson).not.toHaveBeenCalled();
    });

    it("una corrida con params viejos o vacíos (primera versión) corre con los defectos", async () => {
      const r = schema.conversationAnalysisRun;
      const viejo = `can_v1_${tag}`;
      await db.insert(r).values({ id: viejo, organizationId: orgVacia, status: "running", params: { ventanaDias: 90, max: 40, semilla: viejo }, expiresAt: hace(-100), startedAt: new Date() });
      await runner.ejecutarAnalisis(viejo, orgVacia);
      expect((await queries.obtenerCorrida(orgVacia, viejo))!.run).toMatchObject({ status: "failed", error: "pocas_conversaciones" });
      await db.delete(r).where(eq(r.id, viejo));
    });
  });

  describe("fuente «exportación» (Paso 3)", () => {
    const SECRETO = "SECRETO-EXPORT";
    const IGNORADO = "SECRETO-IGNORADO-EXP";
    const tel = "+51 987 654 321";
    const dd = (d: number) => {
      const f = new Date(Date.now() - d * 86_400_000);
      return `${String(f.getDate()).padStart(2, "0")}/${String(f.getMonth() + 1).padStart(2, "0")}/${f.getFullYear()}`;
    };
    /** Un chat de dos personas que termina con el equipo hablando hace 3 días (estrato «abandono»). */
    const chatTxt = (cliente: string, marca: string) =>
      [
        `${dd(4)}, 10:00 - ${cliente}: Hola, precio? ${marca}`,
        `${dd(4)}, 10:05 - Barbería Luvo: Hola, el corte cuesta 77 soles`,
        `${dd(4)}, 10:10 - ${cliente}: Y mañana hay cupo?`,
        `${dd(3)}, 11:00 - Barbería Luvo: Sí, te espero`,
      ].join("\n");
    const archivo = (cliente: string, marca: string) => ({
      nombre: `Chat de WhatsApp con ${cliente}.txt`,
      bytes: new TextEncoder().encode(chatTxt(cliente, marca)),
    });
    let fuente: import("@/server/conversation-analysis/fuentes").FuenteChats;
    let lectura: import("@/server/conversation-analysis/exportacion").LecturaExportacion;
    let exportacion: typeof import("@/server/conversation-analysis/exportacion");
    let fuenteMod: typeof import("@/server/conversation-analysis/fuente-exportacion");

    beforeAll(async () => {
      exportacion = await import("@/server/conversation-analysis/exportacion");
      fuenteMod = await import("@/server/conversation-analysis/fuente-exportacion");
      await db.insert(schema.ignoredNumber).values({ id: `ign_x_${tag}`, organizationId: orgX, channel: "whatsapp", key: "51987654321" });
      lectura = exportacion.leerExportaciones([
        archivo(tel, IGNORADO),
        ...Array.from({ length: 6 }, (_, i) => archivo(`Cliente ${i + 1}`, SECRETO)),
      ]);
      fuente = await fuenteMod.fuenteExportacion(orgX, lectura, { zonaHoraria: "America/Lima" });
    });

    it("excluye el chat de un número ignorado (por el número del título), cuenta los excluidos y respeta los filtros", async () => {
      const p = { ...PARAMS_BASE, ventanaDias: 30 };
      const r = await fuente.listar(new Date(), p);
      expect(r.excluidasIgnoradas).toBe(1);
      expect(r.candidatas).toHaveLength(6);
      expect(r.detalle).toMatchObject({ chatsSubidos: 7, excluidasPorUsuario: 0, sinNumeroVerificable: 6, fueraDeVentana: 0 });
      expect(r.candidatas.every((c) => !c.isTest && c.channel === "whatsapp" && !c.tieneCita && !c.traspaso)).toBe(true);
      // Fuera de la ventana no entra.
      expect((await fuente.listar(new Date(Date.now() + 40 * 86_400_000), p)).detalle).toMatchObject({ fueraDeVentana: 6 });
    });

    it("`excluir` deja fuera chats por nombre y se cuenta aparte", async () => {
      const f2 = await fuenteMod.fuenteExportacion(orgX, lectura, { zonaHoraria: "America/Lima", excluir: ["cliente 1", "CLIENTE 2"] });
      const r = await f2.listar(new Date(), PARAMS_BASE);
      expect(r.candidatas).toHaveLength(4);
      expect(r.detalle).toMatchObject({ excluidasPorUsuario: 2 });
      expect(r.excluidasIgnoradas).toBe(1);
    });

    it("segunda barrera: el chat ignorado nunca se carga, ni siquiera por su id; los demás sí, anonimizando el nombre", async () => {
      expect(await fuente.cargar("exp_1", 50)).toBeNull();
      const d = (await fuente.cargar("exp_2", 50))!;
      expect(d.mensajes).toHaveLength(4);
      expect(d.mensajes.map((m) => m.direction)).toEqual(["in", "out", "in", "out"]);
      expect(d.nombres).toContain("Cliente");
      // Se leen los más recientes.
      expect((await fuente.cargar("exp_2", 2))!.mensajes.map((m) => m.direction)).toEqual(["in", "out"]);
      // Un número que se ignora DESPUÉS de leer la subida tampoco se carga.
      const otra = await fuenteMod.fuenteExportacion(orgX, exportacion.leerExportaciones([archivo("+51 999 888 777", "x")]), { zonaHoraria: "America/Lima" });
      expect(await otra.cargar("exp_1", 50)).not.toBeNull();
      await db.insert(schema.ignoredNumber).values({ id: `ign_x2_${tag}`, organizationId: orgX, channel: "whatsapp", key: "51999888777" });
      expect(await otra.cargar("exp_1", 50)).toBeNull();
      await db.delete(schema.ignoredNumber).where(eq(schema.ignoredNumber.id, `ign_x2_${tag}`));
    });

    it("estimación y corrida con la exportación usan los mismos parámetros; la base de la organización no se toca", async () => {
      const est = await runner.estimarAnalisis(orgX, new Date(), PARAMS_BASE, fuente);
      expect(est).toMatchObject({ fuente: "exportacion", excluidasIgnoradas: 1, seleccionadas: 6, detalleFuente: { chatsSubidos: 7 } });
      expect(est.porEstrato).toEqual({ cita: 0, traspaso: 0, abandono: 6, larga: 0 });
      // La fuente por defecto (la base) de esta organización está vacía: son mundos separados.
      expect((await runner.estimarAnalisis(orgX, new Date(), PARAMS_BASE)).seleccionadas).toBe(0);

      respondeModelo();
      const runId = await runner.crearCorrida(orgX, "usr_1", new Date(), PARAMS_BASE, "exportacion");
      await runner.ejecutarAnalisis(runId, orgX, fuente);
      const { run, propuestas: ps } = (await queries.obtenerCorrida(orgX, runId))!;
      expect(run.status).toBe("done");
      expect(run.params).toMatchObject({ ...PARAMS_BASE, fuente: "exportacion" });
      expect(run).toMatchObject({ selected: est.seleccionadas, analyzed: 6 });
      expect(run.strata).toMatchObject({ fuente: "exportacion", excluidasIgnoradas: 1, porEstrato: est.porEstrato });

      // Al modelo solo llegaron los 6 hilos permitidos: nada del chat ignorado.
      const mapas = chatJson.mock.calls.filter((c) => !(c[1] as { content: string }[])[0]!.content.includes("consultor"));
      expect(mapas).toHaveLength(6);
      const salida = chatJson.mock.calls.map((c) => (c[1] as { content: string }[]).map((m) => m.content).join("\n")).join("\n");
      expect(salida).toContain(SECRETO);
      expect(salida).not.toContain(IGNORADO);

      // NO PERSISTENCIA: ni la corrida ni las propuestas guardan texto de los chats, y no se crearon conversaciones.
      const guardado = JSON.stringify({ run, ps });
      expect(guardado).not.toContain(SECRETO);
      expect(guardado).not.toContain(IGNORADO);
      expect(guardado).not.toMatch(/Cliente \d|Barbería Luvo|77 soles/);
      const convs = await db.select().from(schema.conversation).where(eq(schema.conversation.organizationId, orgX));
      const msgs = await db.select().from(schema.message).where(eq(schema.message.organizationId, orgX));
      const contactos = await db.select().from(schema.contact).where(eq(schema.contact.organizationId, orgX));
      expect([convs.length, msgs.length, contactos.length]).toEqual([0, 0, 0]);
    });

    it("una corrida de exportación NO se corre con la base en silencio: falla con `fuente_no_disponible`", async () => {
      chatJson.mockReset();
      const runId = await runner.crearCorrida(orgX, "usr_1", new Date(Date.now() + 5_000), PARAMS_BASE, "exportacion");
      await runner.ejecutarAnalisis(runId, orgX); // sin la fuente en memoria (p. ej. tras un reinicio)
      expect((await queries.obtenerCorrida(orgX, runId))!.run).toMatchObject({ status: "failed", error: "fuente_no_disponible" });
      expect(chatJson).not.toHaveBeenCalled();
    });
  });

  it("la estimación no llama al modelo", async () => {
    const e = await runner.estimarAnalisis(orgA, AHORA);
    expect(e.seleccionadas).toBe(10);
    expect(e.suficiente).toBe(true);
    expect(chatJson).not.toHaveBeenCalled();
    expect((await runner.estimarAnalisis(orgVacia, AHORA)).suficiente).toBe(false);
  });

  it("los mensajes cargados son de SU organización: una conversación ajena devuelve null", async () => {
    const { candidatas: c } = await seleccion.listarCandidatas(orgB, AHORA);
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
  describe("propuestas de mejora del agente: versiones y reversión (Paso 4)", () => {
    const INSTR = "Eres el asistente de Casa Luna. Atiende con calidez.\nTeléfono de la tienda: +51 999 888 777.";
    const INSTR_NUEVA = `${INSTR}\nPregunta siempre el servicio antes de ofrecer horario.`;
    const P = () => schema.conversationAnalysisProposal;
    const perfilV = async () => (await db.select().from(schema.agentProfile).where(eq(schema.agentProfile.organizationId, orgV)))[0]!;
    const propDe = async (kind: string) => (await db.select().from(P()).where(eq(P().organizationId, orgV))).find((x) => x.kind === kind)!;
    const recarga = async (id: string) => (await db.select().from(P()).where(eq(P().id, id)))[0]!;
    let runV = "";
    let promptInforme = "";

    beforeAll(async () => {
      await db.insert(schema.agentProfile).values({ id: `ap_cw_${tag}`, organizationId: orgV, name: "Luna", enabled: true, tone: "Formal", instructions: INSTR });
      for (let i = 0; i < 6; i++) await conCita(orgV);
      chatJson.mockReset();
      chatJson.mockImplementation(async (_s: unknown, messages: { role: string; content: string }[]) =>
        messages[0]!.content.includes("consultor")
          ? {
              ...INFORME_OK,
              data: {
                ...INFORME_OK.data,
                propuestas: [
                  { tipo: "instrucciones", titulo: "Preguntar el servicio", motivo: "Lo piden antes de agendar", conversaciones: 6, texto: INSTR_NUEVA },
                  { tipo: "calificacion", titulo: "Calificar", motivo: "m", conversaciones: 5, preguntas: ["¿Qué servicio buscas?", "¿Qué día te acomoda?"] },
                  { tipo: "objeciones", titulo: "Precio", motivo: "m", conversaciones: 4, objeciones: [{ objecion: "Es caro", respuesta: "Incluye todo el servicio" }] },
                  { tipo: "contexto", titulo: "Recordar", motivo: "m", conversaciones: 3, recordar: ["el servicio elegido"], noRepreguntar: ["el día ya dado"] },
                  { tipo: "regla_escalado", titulo: "Escalar", motivo: "m", conversaciones: 2, texto: "Pasa a una persona si hay un reclamo." },
                  { tipo: "tono", titulo: "Tono", motivo: "m", conversaciones: 2, texto: "Cercano y de tú." },
                  { tipo: "instrucciones", titulo: "Con correo", motivo: "m", conversaciones: 2, texto: `${INSTR}\nEscribe a nuevo@correo.com` },
                ],
              },
            }
          : MAPA_OK
      );
      runV = await runner.crearCorrida(orgV, "usr_1", AHORA);
      await runner.ejecutarAnalisis(runV, orgV);
      // `beforeEach` limpia el registro de llamadas: se guarda aquí lo que salió al modelo en el informe.
      const informe = chatJson.mock.calls.find((c) => (c[1] as { content: string }[])[0]!.content.includes("consultor"))!;
      promptInforme = (informe[1] as { content: string }[])[1]!.content;
    });

    it("el informe recibe las instrucciones actuales y guarda los tipos nuevos como borradores", async () => {
      expect(promptInforme).toContain("Casa Luna");
      const ps = await db.select().from(P()).where(eq(P().runId, runV));
      // La segunda propuesta de instrucciones (con un correo nuevo) se descartó.
      expect(ps.map((p) => p.kind).sort()).toEqual(["calificacion", "contexto", "instrucciones", "objeciones", "regla_escalado", "tono"]);
      expect(ps.every((p) => p.status === "proposed" && p.appliedSnapshot === null)).toBe(true);
      const ins = ps.find((p) => p.kind === "instrucciones")!;
      expect(ins.payload).toMatchObject({ texto: INSTR_NUEVA, base: INSTR });
      expect(ps.find((p) => p.kind === "calificacion")!.payload).toMatchObject({ preguntas: ["¿Qué servicio buscas?", "¿Qué día te acomoda?"] });
      expect((await perfilV()).instructions).toBe(INSTR); // nada se aplicó solo
    });

    it("la comparación muestra actual vs. propuesto sin modificar nada", async () => {
      const r = (await queries.obtenerCorrida(orgV, runV))!;
      const ins = r.propuestas.find((p) => p.kind === "instrucciones")!;
      expect(ins.comparacion).toMatchObject({ actual: INSTR, propuesto: INSTR_NUEVA, baseCambio: false });
      expect(ins.comparacion!.diff.filter((d) => d.tipo === "agregada").map((d) => d.texto)).toEqual(["Pregunta siempre el servicio antes de ofrecer horario."]);
      expect(r.propuestas.find((p) => p.kind === "regla_escalado")!.comparacion).toBeNull();
      expect((await perfilV()).instructions).toBe(INSTR);
    });

    it("aplicar instrucciones guarda la versión anterior; revertir la restaura; no se repite", async () => {
      const ins = await propDe("instrucciones");
      expect(await propuestas.decidirPropuesta(orgV, "usr_1", ins.id, { accion: "aplicar" })).toEqual({ ok: true, estado: "applied" });
      expect((await perfilV()).instructions).toBe(INSTR_NUEVA);
      expect((await recarga(ins.id)).appliedSnapshot).toEqual({ campo: "instructions", anterior: INSTR, aplicado: INSTR_NUEVA });
      expect((await queries.obtenerCorrida(orgV, runV))!.propuestas.find((p) => p.id === ins.id)!.comparacion).toMatchObject({ revertible: true });

      expect(await propuestas.revertirPropuesta(orgV, "usr_9", ins.id)).toEqual({ ok: true, estado: "reverted" });
      expect((await perfilV()).instructions).toBe(INSTR);
      expect(await recarga(ins.id)).toMatchObject({ status: "reverted", revertedBy: "usr_9" });
      expect(await propuestas.revertirPropuesta(orgV, "usr_9", ins.id)).toMatchObject({ ok: false, error: "no_revertible" });
      expect(await propuestas.decidirPropuesta(orgV, "usr_1", ins.id, { accion: "aplicar" })).toEqual({ ok: false, error: "ya_decidida" });
    });

    it("los bloques (preguntas, objeciones, contexto) se agregan a las instrucciones y se revierten por separado", async () => {
      const cal = await propDe("calificacion");
      const obj = await propDe("objeciones");
      expect(await propuestas.decidirPropuesta(orgV, "usr_1", cal.id, { accion: "aplicar", texto: "1. ¿Qué servicio buscas?\n2. ¿Para cuándo?" })).toMatchObject({ ok: true });
      expect(await propuestas.decidirPropuesta(orgV, "usr_1", obj.id, { accion: "aplicar" })).toMatchObject({ ok: true });
      const aplicadas = (await perfilV()).instructions!;
      expect(aplicadas.startsWith(INSTR)).toBe(true);
      expect(aplicadas).toContain("## Preguntas de calificación\n1. ¿Qué servicio buscas?\n2. ¿Para cuándo?");
      expect(aplicadas).toContain("## Manejo de objeciones\n- Si el cliente dice «Es caro»: Incluye todo el servicio");

      // Revertir la PRIMERA no es seguro: la segunda cambió el campo después → no se pisa.
      expect(await propuestas.revertirPropuesta(orgV, "usr_9", cal.id)).toMatchObject({ ok: false, error: "cambio_posterior" });
      expect((await perfilV()).instructions).toBe(aplicadas);
      expect((await recarga(cal.id)).status).toBe("applied");
      // En orden inverso sí.
      expect(await propuestas.revertirPropuesta(orgV, "usr_9", obj.id)).toMatchObject({ ok: true });
      expect(await propuestas.revertirPropuesta(orgV, "usr_9", cal.id)).toMatchObject({ ok: true });
      expect((await perfilV()).instructions).toBe(INSTR);
    });

    it("un cambio manual posterior bloquea la reversión; revertir ajena u otra organización no existe", async () => {
      const ctx = await propDe("contexto");
      await propuestas.decidirPropuesta(orgV, "usr_1", ctx.id, { accion: "aplicar" });
      await db.update(schema.agentProfile).set({ instructions: "Editado a mano" }).where(eq(schema.agentProfile.organizationId, orgV));
      expect(await propuestas.revertirPropuesta(orgV, "usr_9", ctx.id)).toMatchObject({ ok: false, error: "cambio_posterior" });
      expect((await perfilV()).instructions).toBe("Editado a mano");
      expect(await propuestas.revertirPropuesta(orgB, "usr_b", ctx.id)).toEqual({ ok: false, error: "not_found" });
      await db.update(schema.agentProfile).set({ instructions: INSTR }).where(eq(schema.agentProfile.organizationId, orgV));
    });

    it("tono: versión anterior y reversión; la regla de escalado sigue sin aplicarse", async () => {
      const tono = await propDe("tono");
      expect(await propuestas.decidirPropuesta(orgV, "usr_1", tono.id, { accion: "aplicar" })).toMatchObject({ ok: true });
      expect((await perfilV()).tone).toBe("Cercano y de tú.");
      expect(await propuestas.revertirPropuesta(orgV, "usr_1", tono.id)).toMatchObject({ ok: true });
      expect((await perfilV()).tone).toBe("Formal");
      const esc = await propDe("regla_escalado");
      expect(await propuestas.decidirPropuesta(orgV, "usr_1", esc.id, { accion: "aplicar" })).toEqual({ ok: false, error: "no_aplicable" });
      expect(await propuestas.revertirPropuesta(orgV, "usr_1", esc.id)).toMatchObject({ ok: false, error: "no_revertible" });
    });

    it("P/R: revertir borra la entrada creada, salvo que se haya editado", async () => {
      const p = P();
      const crear = async (k: string) => {
        const id = `cap_k${k}_${tag}`;
        await db.insert(p).values({ id, organizationId: orgV, runId: runV, kind: "kb_qa", title: `kb ${k}`, payload: { pregunta: `¿Pregunta ${k}?`, respuesta: `Respuesta ${k}` } });
        return id;
      };
      const a = await crear("a");
      const ra = (await propuestas.decidirPropuesta(orgV, "usr_1", a, { accion: "aplicar" })) as { kbEntryId: string };
      expect(await propuestas.revertirPropuesta(orgV, "usr_1", a)).toMatchObject({ ok: true });
      expect(await db.select().from(schema.kbEntry).where(eq(schema.kbEntry.id, ra.kbEntryId))).toHaveLength(0);

      const b = await crear("b");
      const rb = (await propuestas.decidirPropuesta(orgV, "usr_1", b, { accion: "aplicar" })) as { kbEntryId: string };
      await db.update(schema.kbEntry).set({ answer: "otra" }).where(eq(schema.kbEntry.id, rb.kbEntryId));
      expect(await propuestas.revertirPropuesta(orgV, "usr_1", b)).toMatchObject({ ok: false, error: "cambio_posterior" });
      expect(await db.select().from(schema.kbEntry).where(eq(schema.kbEntry.id, rb.kbEntryId))).toHaveLength(1);
    });

    it("aplicar es atómico: si las instrucciones quedarían pasadas de 8000, no se marca nada", async () => {
      await db.update(schema.agentProfile).set({ instructions: "x".repeat(7800) }).where(eq(schema.agentProfile.organizationId, orgV));
      const id = `cap_big_${tag}`;
      await db.insert(P()).values({ id, organizationId: orgV, runId: runV, kind: "contexto", title: "grande", payload: { texto: "y".repeat(1000) } });
      expect(await propuestas.decidirPropuesta(orgV, "usr_1", id, { accion: "aplicar" })).toMatchObject({ ok: false, error: "invalido" });
      expect(await recarga(id)).toMatchObject({ status: "proposed", decidedBy: null, appliedSnapshot: null });
      expect((await perfilV()).instructions).toHaveLength(7800);
    });

    it("sin perfil: no se aplica y la propuesta sigue abierta", async () => {
      await db.delete(schema.agentProfile).where(eq(schema.agentProfile.organizationId, orgV));
      const solo = `cap_np2_${tag}`;
      await db.insert(P()).values({ id: solo, organizationId: orgV, runId: runV, kind: "saludo", title: "s", payload: { texto: "Hola" } });
      expect(await propuestas.decidirPropuesta(orgV, "usr_1", solo, { accion: "aplicar" })).toEqual({ ok: false, error: "sin_perfil" });
      expect((await recarga(solo)).status).toBe("proposed");
    });
  });
});
