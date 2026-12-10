import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * A5 + D5 contra PostgreSQL REAL (`pnpm test:db`): la selección del barrido durable (`candidatasDelBarrido` /
 * `tickAgent`), la marca de «atendido» y el tope de mensajes de la IA por hora. El pipeline y la configuración de la
 * IA se simulan (aquí solo importa QUÉ se agenda). Crea y borra sus propias organizaciones.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

const scheduleAgentTurn = vi.fn();
const enCurso = new Set<string>();
vi.mock("@/server/ai/pipeline", () => ({
  scheduleAgentTurn: (...a: unknown[]) => scheduleAgentTurn(...a),
  turnoEnCurso: (id: string) => enCurso.has(id),
}));
vi.mock("@/lib/ai/provider", () => ({ isAiConfiguredFor: async () => true }));

describe.skipIf(!live)("barrido durable y tope por hora", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let tickAgent: typeof import("@/server/ai/barrido")["tickAgent"];
  let marcar: typeof import("@/server/ai/atendido")["marcarEntranteAtendido"];
  let topeHorarioSuperado: typeof import("@/server/ai/tope")["topeHorarioSuperado"];

  const tag = Date.now().toString(36);
  const orgA = `org_ba_${tag}`;
  const orgB = `org_bb_${tag}`; // agente apagado
  const NOW = new Date();
  const hace = (min: number) => new Date(NOW.getTime() - min * 60_000);
  let n = 0;

  /** Una conversación real con su contacto y un entrante de hace `min` minutos. */
  async function conv(org: string, opts: { min?: number; aiEnabled?: boolean; handoff?: boolean; isTest?: boolean; ignorado?: boolean } = {}) {
    const k = `${tag}_${++n}`;
    const contactId = `ct_b_${k}`;
    const id = `cv_b_${k}`;
    const wa = `5215500${String(n).padStart(6, "0")}`;
    await db.insert(schema.contact).values({ id: contactId, organizationId: org, name: `C${n}`, waIdentity: wa, phone: wa });
    await db.insert(schema.conversation).values({
      id,
      organizationId: org,
      contactId,
      isTest: opts.isTest ?? false,
      aiEnabled: opts.aiEnabled ?? true,
      handoffAt: opts.handoff ? new Date() : null,
      lastInboundAt: hace(opts.min ?? 10),
    });
    const inboundId = `msg_bi_${k}`;
    await db.insert(schema.message).values({
      id: inboundId,
      organizationId: org,
      conversationId: id,
      direction: "in",
      text: "hola",
      createdAt: hace(opts.min ?? 10),
    });
    if (opts.ignorado) {
      const { primaryIgnoreKey } = await import("@/lib/ignored-number");
      await db.insert(schema.ignoredNumber).values({
        id: `ign_b_${k}`,
        organizationId: org,
        channel: "whatsapp",
        key: primaryIgnoreKey({ channel: "whatsapp", phone: wa, waIdentity: wa, waUserId: null })!,
      });
    }
    return { id, inboundId, contactId };
  }
  async function saliente(org: string, conversationId: string, origin: "ai" | "operator" | "automation", min: number, status = "sent") {
    await db.insert(schema.message).values({
      id: `msg_bo_${tag}_${++n}`,
      organizationId: org,
      conversationId,
      direction: "out",
      text: "x",
      origin,
      aiGenerated: origin === "ai",
      status: status as "sent",
      createdAt: hace(min),
    });
  }

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const lib = await import("@/lib/db");
    db = lib.getDb();
    schema = lib.schema;
    ({ tickAgent } = await import("@/server/ai/barrido"));
    ({ marcarEntranteAtendido: marcar } = await import("@/server/ai/atendido"));
    ({ topeHorarioSuperado } = await import("@/server/ai/tope"));
    for (const [id, nombre] of [[orgA, "A"], [orgB, "B"]] as const) {
      await db.insert(schema.organization).values({ id, name: `Barrido ${nombre} ${tag}`, slug: `ba-${nombre}-${tag}` });
    }
    await db.insert(schema.agentProfile).values({ id: `ap_ba_${tag}`, organizationId: orgA, name: "Ana", enabled: true });
    await db.insert(schema.agentProfile).values({ id: `ap_bb_${tag}`, organizationId: orgB, name: "Bea", enabled: false });
  });

  beforeEach(async () => {
    scheduleAgentTurn.mockReset();
    enCurso.clear();
    // Cada prueba parte de una org limpia de conversaciones (las filas se borran en cascada).
    for (const o of [orgA, orgB]) await db.delete(schema.conversation).where(eq(schema.conversation.organizationId, o));
    (globalThis as { __voceroAgentSweeper?: unknown }).__voceroAgentSweeper = undefined;
  });

  afterAll(async () => {
    if (!db) return;
    for (const id of [orgA, orgB]) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  });

  const agendadas = () => scheduleAgentTurn.mock.calls.map((c) => c[0] as string);

  it("un entrante sin respuesta se retoma por el MISMO camino del coalesce, con su id y sin espera", async () => {
    const c = await conv(orgA);
    expect(await tickAgent({ now: NOW })).toEqual({ agendados: 1 });
    expect(scheduleAgentTurn).toHaveBeenCalledWith(c.id, c.inboundId, 0);
  });

  it("no retoma: muy reciente, más de 2 h, IA apagada, traspasada, prueba o agente apagado", async () => {
    await conv(orgA, { min: 1 });
    await conv(orgA, { min: 121 });
    await conv(orgA, { aiEnabled: false });
    await conv(orgA, { handoff: true });
    await conv(orgA, { isTest: true });
    await conv(orgB);
    expect(await tickAgent({ now: NOW })).toEqual({ agendados: 0 });
    expect(scheduleAgentTurn).not.toHaveBeenCalled();
  });

  it("una persona o la IA ya contestaron: no se retoma; una automatización o un envío fallido NO cuentan como respuesta", async () => {
    const persona = await conv(orgA);
    await saliente(orgA, persona.id, "operator", 5);
    const ia = await conv(orgA);
    await saliente(orgA, ia.id, "ai", 5);
    const auto = await conv(orgA);
    await saliente(orgA, auto.id, "automation", 5);
    const fallido = await conv(orgA);
    await saliente(orgA, fallido.id, "ai", 5, "failed");
    await tickAgent({ now: NOW });
    expect(agendadas().sort()).toEqual([auto.id, fallido.id].sort());
  });

  it("un entrante ya atendido no se repite; uno nuevo del mismo chat sí", async () => {
    const c = await conv(orgA);
    await marcar(orgA, c.id, c.inboundId);
    expect(await tickAgent({ now: NOW })).toEqual({ agendados: 0 });
    // Llega otro entrante (más nuevo que el marcado).
    const nuevo = `msg_bn_${tag}`;
    await db.insert(schema.message).values({ id: nuevo, organizationId: orgA, conversationId: c.id, direction: "in", text: "otra", createdAt: hace(5) });
    await db.update(schema.conversation).set({ lastInboundAt: hace(5) }).where(eq(schema.conversation.id, c.id));
    (globalThis as { __voceroAgentSweeper?: unknown }).__voceroAgentSweeper = undefined;
    await tickAgent({ now: NOW });
    expect(scheduleAgentTurn).toHaveBeenCalledWith(c.id, nuevo, 0);
  });

  it("con un turno en curso no se pisa", async () => {
    const c = await conv(orgA);
    enCurso.add(c.id);
    expect(await tickAgent({ now: NOW })).toEqual({ agendados: 0 });
  });

  it("un número ignorado se calla sin traspaso ni aviso y queda marcado (no tapa a las demás)", async () => {
    const ign = await conv(orgA, { ignorado: true, min: 30 });
    const ok = await conv(orgA, { min: 10 });
    await tickAgent({ now: NOW });
    expect(agendadas()).toEqual([ok.id]);
    const [fila] = await db.select().from(schema.conversation).where(eq(schema.conversation.id, ign.id));
    expect(fila!.aiAttendedInboundId).toBe(ign.inboundId);
    expect(fila!.handoffAt).toBeNull();
    expect(fila!.aiEnabled).toBe(true);
  });

  it("70 conversaciones calladas y marcadas NO tapan a una pendiente más nueva (la página de candidatas no se llena)", async () => {
    // Más viejas, sin saliente (el agente decidió callar) y con el entrante marcado como atendido.
    for (let i = 0; i < 70; i++) {
      const c = await conv(orgA, { min: 100 + (i % 10) });
      await marcar(orgA, c.id, c.inboundId);
    }
    const nueva = await conv(orgA, { min: 5 }); // más nueva que todas, sin marcar
    const { candidatasDelBarrido } = await import("@/server/ai/barrido");
    // Con el LIMIT de una pasada (20 × 3), antes de esta condición las 70 viejas ocupaban toda la página.
    const filas = await candidatasDelBarrido(NOW, 60);
    expect(filas.map((f) => f.id)).toEqual([nueva.id]);
    expect(await tickAgent({ now: NOW })).toEqual({ agendados: 1 });
    expect(agendadas()).toEqual([nueva.id]);
    expect(scheduleAgentTurn).toHaveBeenCalledWith(nueva.id, nueva.inboundId, 0);
  });

  it("un entrante NUEVO tras uno atendido vuelve a ser candidato", async () => {
    const c = await conv(orgA, { min: 30 });
    await marcar(orgA, c.id, c.inboundId);
    const k = `${tag}_nuevo_${++n}`;
    await db.insert(schema.message).values({ id: `msg_bi_${k}`, organizationId: orgA, conversationId: c.id, direction: "in", text: "otra cosa", createdAt: hace(10) });
    await db.update(schema.conversation).set({ lastInboundAt: hace(10) }).where(eq(schema.conversation.id, c.id));
    const { candidatasDelBarrido } = await import("@/server/ai/barrido");
    expect((await candidatasDelBarrido(NOW, 60)).map((f) => f.id)).toEqual([c.id]);
  });

  it("D4: tope de 20 por pasada, lo más viejo primero", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push((await conv(orgA, { min: 100 - i })).id); // i=0 es la más VIEJA
    expect((await tickAgent({ now: NOW })).agendados).toBe(20);
    // Las 20 más viejas, de la más vieja a la más reciente.
    expect(agendadas()).toEqual(ids.slice(0, 20));
  });

  it("el mismo entrante se agenda como máximo 3 veces", async () => {
    await conv(orgA);
    for (let i = 0; i < 5; i++) await tickAgent({ now: NOW });
    expect(scheduleAgentTurn).toHaveBeenCalledTimes(3);
  });

  it("D5: el tope por hora cuenta solo mensajes de la IA de esa conversación en la última hora", async () => {
    const c = await conv(orgA);
    const otra = await conv(orgA);
    for (let i = 0; i < 29; i++) await saliente(orgA, c.id, "ai", 10);
    expect(await topeHorarioSuperado(orgA, c.id, NOW)).toBe(false);
    await saliente(orgA, c.id, "ai", 10);
    expect(await topeHorarioSuperado(orgA, c.id, NOW)).toBe(true);
    // Otros orígenes, mensajes viejos y otra conversación no cuentan.
    expect(await topeHorarioSuperado(orgA, otra.id, NOW)).toBe(false);
    expect(await topeHorarioSuperado(orgA, c.id, new Date(NOW.getTime() + 2 * 60 * 60_000))).toBe(false);
    // Aislamiento por organización.
    expect(await topeHorarioSuperado(orgB, c.id, NOW)).toBe(false);
  });
});
