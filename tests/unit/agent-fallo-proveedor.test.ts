import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decidirFalloDelModelo, ESPERAS_REINTENTO_MS } from "@/lib/agent/falla-modelo";
import { clasificarFalloDelProveedor, ProviderEmptyResponseError } from "@/lib/ai/failure";

/**
 * A1 — Una caída pasajera del proveedor de IA no traspasa la conversación: se reintenta con espera creciente
 * (20 s, 90 s, 5 min) y, agotados los reintentos, se traspasa con UN aviso agregado. Aquí: las decisiones puras
 * y el coalesce de `pipeline.ts` con temporizadores falsos.
 */

describe("clasificarFalloDelProveedor", () => {
  const http = (status: number) => Object.assign(new Error("x"), { name: "ProviderHttpError", status });
  it.each([
    [http(429), true],
    [http(503), true],
    [http(408), true],
    [http(400), false],
    [http(401), false],
    [http(402), false],
    [http(404), false],
    [Object.assign(new Error("t"), { name: "AbortError" }), true],
    [new TypeError("fetch failed"), true],
    [new ProviderEmptyResponseError(), true],
    [new Error("URL rechazada"), false],
    ["texto raro", false],
    [null, false],
  ])("%#", (err, transient) => {
    expect(clasificarFalloDelProveedor(err).transient).toBe(transient);
  });
});

describe("decidirFalloDelModelo", () => {
  const base = { error: "provider_error" as const, coalesce: true, fallosPrevios: 0 };
  it("not_configured → silencio", () => {
    expect(decidirFalloDelModelo({ ...base, error: "not_configured", transient: true })).toEqual({ accion: "silencio" });
  });
  it("pasajero → reintenta con 20 s, 90 s y 5 min", () => {
    expect(ESPERAS_REINTENTO_MS).toEqual([20_000, 90_000, 300_000]);
    for (const [i, enMs] of ESPERAS_REINTENTO_MS.entries()) {
      expect(decidirFalloDelModelo({ ...base, transient: true, fallosPrevios: i })).toEqual({ accion: "reintentar", enMs });
    }
  });
  it("pasajero con reintentos agotados → traspasa con aviso agregado", () => {
    expect(decidirFalloDelModelo({ ...base, transient: true, fallosPrevios: 3 })).toEqual({ accion: "traspasar", agregado: true });
  });
  it("no pasajero, desconocido o salida inválida → traspasa como siempre (aviso individual)", () => {
    for (const x of [{ transient: false }, { transient: undefined }, { error: "invalid_output" as const, transient: true }]) {
      expect(decidirFalloDelModelo({ ...base, ...x })).toEqual({ accion: "traspasar", agregado: false });
    }
  });
  it("fuera del coalesce (Laboratorio) traspasa al instante", () => {
    expect(decidirFalloDelModelo({ ...base, transient: true, coalesce: false })).toEqual({ accion: "traspasar", agregado: false });
  });
});

// ── El coalesce, con la base y el modelo simulados ────────────────────────────────────────────────────────────
const sendText = vi.fn();
const chatJson = vi.fn();
const settle = vi.fn(async () => {});
const notifyHandoff = vi.fn(async () => {});
const avisar = vi.fn(async () => {});
const beginMeter = vi.fn();

vi.mock("@/server/inbox/send", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/server/inbox/send")>();
  return { ...original, sendText };
});
vi.mock("@/lib/ai", () => ({ chatJson }));
vi.mock("@/server/ai/ignored", () => ({ isConversationSilenced: async () => false }));
vi.mock("@/server/ai/metering", () => ({ beginAiTurnMeter: (...a: unknown[]) => beginMeter(...a) }));
vi.mock("@/server/ai/credentials", () => ({
  getAiCredentialPublic: async () => null,
  getAiCredentialSecret: async () => null,
}));
vi.mock("@/server/attribution/store", () => ({ getAttributionForConversation: async () => null }));
vi.mock("@/server/ai/turn-context", () => ({ loadTemporalContext: async () => "FECHA" }));
vi.mock("@/server/ai/turn-guard", () => ({ revalidarTurno: async () => ({ ok: true }) }));
// La cola de automatizaciones no es lo que se prueba aquí: sin tareas pendientes el agente no espera.
vi.mock("@/server/ai/automation-priority", () => ({ esperaPorAutomatizacion: async () => ({ esperar: false }) }));
// B1 — la ficha no consume selects posicionales de este arnés.
vi.mock("@/server/ai/client-context", () => ({ loadFichaCliente: async () => null }));
// D5 — el tope por hora no consume selects posicionales de este arnés.
vi.mock("@/server/ai/tope", () => ({ topeHorarioSuperado: async () => false, topesDeCosto: () => ({ maxTokens: 0, maxRespuestasPorHora: 0 }) }));
vi.mock("@/server/notifications/service", () => ({ notifyHandoff }));
vi.mock("@/server/ai/outage", () => ({ avisarAgenteSinRespuesta: avisar }));

const selectQueue: unknown[][] = [];
const updates: Record<string, unknown>[] = [];
function thenableChain(rows: unknown[]) {
  const chain: Record<string, unknown> = {};
  for (const m of ["from", "innerJoin", "where", "orderBy", "limit"]) chain[m] = () => chain;
  (chain as { then: unknown }).then = (resolve: (v: unknown) => void) => Promise.resolve(rows).then(resolve);
  return chain;
}
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    select: () => thenableChain(selectQueue.shift() ?? []),
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        const chain = {
          onConflictDoNothing: () => chain,
          returning: () => Promise.resolve([values]),
          then: (resolve: (v: unknown) => void) => Promise.resolve([values]).then(resolve),
        };
        return chain;
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updates.push(values);
        return {
          where: () => {
            const chain = {
              returning: () => Promise.resolve([{ id: "cv_1" }]),
              then: (resolve: (v: unknown) => void) => Promise.resolve([{ id: "cv_1" }]).then(resolve),
            };
            return chain;
          },
        };
      },
    }),
  }),
  schema: new Proxy({}, { get: (_t, table) => new Proxy({}, { get: (_t2, col) => `${String(table)}.${String(col)}` }) }),
}));

const conversacion = {
  id: "cv_1", organizationId: "org_1", contactId: "ct_1", channel: "whatsapp", isTest: false,
  aiEnabled: true, handoffAt: null, handoffReason: null, lastInboundAt: new Date(),
};
const perfil = { id: "agp_1", organizationId: "org_1", enabled: true, name: "Asistente", tone: null, instructions: null, escalationRules: null, greeting: null };
/** Las filas que lee UN turno (6 consultas): conversación, perfil, historial, kb, etapas y una más. */
const unTurno = (ids: string[]) =>
  selectQueue.push(
    [conversacion],
    [perfil],
    ids.map((id, i) => ({ id, direction: "in", type: "text", text: `hola ${id}`, mediaAssetId: null, aiGenerated: false, createdAt: new Date(Date.now() + i) })),
    [],
    [],
    [] // captionsDe y lo que lea después
  );
const FALLA = { ok: false, error: "provider_error", detail: "boom", transient: true, status: 503 } as const;
const OK = { ok: true, data: { action: "reply", text: "¡Hola!" }, raw: "{}" } as const;

let scheduleAgentTurn: typeof import("@/server/ai/pipeline")["scheduleAgentTurn"];
let runAgentTurn: typeof import("@/server/ai/pipeline")["runAgentTurn"];

beforeAll(async () => {
  ({ scheduleAgentTurn, runAgentTurn } = await import("@/server/ai/pipeline"));
}, 60_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  selectQueue.length = 0;
  updates.length = 0;
  for (const m of [sendText, chatJson, settle, notifyHandoff, avisar, beginMeter]) m.mockReset();
  sendText.mockResolvedValue({ messageId: "msg_out" });
  settle.mockResolvedValue(undefined);
  beginMeter.mockResolvedValue({ blocked: false, usage: { service: "ai" }, settle });
  vi.stubEnv("OPENROUTER_API_TOKEN", "token-test");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("A1 — el coalesce reintenta una caída pasajera", () => {
  it("falla una vez y responde en el reintento: un solo envío, sin traspaso, sin aviso", async () => {
    chatJson.mockResolvedValueOnce(FALLA).mockResolvedValueOnce(OK);
    unTurno(["m1"]);
    unTurno(["m1"]);
    scheduleAgentTurn("cv_1", "m1", 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(chatJson).toHaveBeenCalledTimes(1);
    expect(sendText).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(19_000); // aún no toca (20 s)
    expect(chatJson).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(chatJson).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(updates.some((u) => u.handoffReason)).toBe(false);
    expect(notifyHandoff).not.toHaveBeenCalled();
    expect(avisar).not.toHaveBeenCalled();
    // El fallo no cobra y el reintento sí, una vez; la medición del reintento lleva su número.
    expect(settle).toHaveBeenCalledTimes(2);
    expect(beginMeter.mock.calls.map((c) => (c[0] as { reintento?: number }).reintento)).toEqual([0, 1]);
  });

  it("agota los 3 reintentos (20 s, 90 s, 5 min): traspasa UNA vez, sin aviso individual y con el aviso agregado", async () => {
    chatJson.mockResolvedValue(FALLA);
    for (let i = 0; i < 4; i++) unTurno(["m1"]);
    scheduleAgentTurn("cv_1", "m1", 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(chatJson).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(chatJson).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(chatJson).toHaveBeenCalledTimes(3);
    expect(updates.some((u) => u.handoffReason)).toBe(false);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(chatJson).toHaveBeenCalledTimes(4);
    expect(updates.filter((u) => u.handoffReason === "error")).toHaveLength(1);
    expect(notifyHandoff).not.toHaveBeenCalled();
    expect(avisar).toHaveBeenCalledTimes(1);
    expect(avisar).toHaveBeenCalledWith("org_1");
    // No queda nada programado: sin bucle.
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(chatJson).toHaveBeenCalledTimes(4);
  });

  it("si el cliente escribe durante la espera, el reintento se adelanta y atiende ambos mensajes (sin reiniciar el tope)", async () => {
    chatJson.mockResolvedValueOnce(FALLA).mockResolvedValueOnce(OK);
    unTurno(["m1"]);
    unTurno(["m1", "m2"]);
    scheduleAgentTurn("cv_1", "m1", 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(chatJson).toHaveBeenCalledTimes(1);
    scheduleAgentTurn("cv_1", "m2", 50); // llega a los 10 ms: la espera de 20 s se reemplaza por la de agrupado
    await vi.advanceTimersByTimeAsync(60);
    expect(chatJson).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(beginMeter.mock.calls[1]![0]).toMatchObject({ reintento: 1 });
  });

  it("un fallo NO pasajero traspasa de inmediato con su aviso individual (como siempre)", async () => {
    chatJson.mockResolvedValue({ ok: false, error: "provider_error", detail: "400", transient: false, status: 400 });
    unTurno(["m1"]);
    scheduleAgentTurn("cv_1", "m1", 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(updates.filter((u) => u.handoffReason === "error")).toHaveLength(1);
    expect(notifyHandoff).toHaveBeenCalledTimes(1);
    expect(avisar).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(chatJson).toHaveBeenCalledTimes(1);
  });

  it("not_configured: silencio total", async () => {
    chatJson.mockResolvedValue({ ok: false, error: "not_configured", detail: "x" });
    unTurno(["m1"]);
    scheduleAgentTurn("cv_1", "m1", 0);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(chatJson).toHaveBeenCalledTimes(1);
    // Sin traspaso ni aviso; el entrante cuenta como atendido (A5): el barrido no lo repite en cada pasada.
    expect(updates.filter((u) => !("aiAttendedInboundId" in u))).toEqual([]);
    expect(notifyHandoff).not.toHaveBeenCalled();
    expect(avisar).not.toHaveBeenCalled();
  });

  it("A5: un reintento pendiente NO marca el entrante; el turno que por fin cierra, sí", async () => {
    chatJson.mockResolvedValueOnce(FALLA).mockResolvedValue({ ok: true, data: { action: "reply", text: "ok" }, raw: "{}" });
    unTurno(["m1"]);
    scheduleAgentTurn("cv_1", "m1", 0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(updates.some((u) => "aiAttendedInboundId" in u)).toBe(false);
    unTurno(["m1"]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(updates.filter((u) => "aiAttendedInboundId" in u)).toEqual([{ aiAttendedInboundId: "m1" }]);
  });

  it("fuera del coalesce (Laboratorio, runAgentTurn directo) un fallo pasajero traspasa al instante", async () => {
    chatJson.mockResolvedValue(FALLA);
    unTurno(["m1"]);
    const leido = await runAgentTurn("cv_1");
    expect(leido?.reintento).toBeUndefined();
    expect(updates.filter((u) => u.handoffReason === "error")).toHaveLength(1);
    expect(notifyHandoff).toHaveBeenCalledTimes(1);
  });
});
