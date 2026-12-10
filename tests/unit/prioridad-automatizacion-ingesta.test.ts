import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTOMATIZACION_ESPERA_MAX_MS,
  AUTOMATIZACION_PASO_MS,
} from "@/lib/agent/prioridad-automatizacion";
import type { SendPlan } from "@/lib/automation-reach";
import { emitAdReferral } from "@/server/automation/ad-referral";
import type { EnqueueInput, FlowRef, TriggerStore } from "@/server/automation/trigger-store";

/**
 * La automatización sale ANTES que el agente: lo que lo garantiza en la ingesta y en la capa de servidor (rápido, sin
 * base de datos ni E2E). La regla pura vive en `prioridad-automatizacion.test.ts`.
 */

/* ─── 1. Contacto nuevo por anuncio: la ventana de 24 h no descarta el flujo ─── */

const NOW = new Date("2026-12-10T15:00:00Z");
const flow: FlowRef = { id: "fl_1", organizationId: "org_1", triggerConfig: null };
const input = { organizationId: "org_1", contactId: "ct_1", sourceId: "AD1", headline: null };
const ctx = async () => ({ adSourceId: "AD1" });
const jerarquia = async () => ({ adId: "AD1", adsetId: null, campaignId: null });

const planTexto: SendPlan = { sends: [], first: { stepId: "s1", kind: "text", delayMs: 0 } };
const planPlantilla: SendPlan = { sends: [], first: { stepId: "s1", kind: "template", delayMs: 0 } };

function store(opts: { lastInboundAt: Date | null; plan: SendPlan }) {
  const encolados: EnqueueInput[] = [];
  const omitidos: { reason: string }[] = [];
  const s = {
    activeFlows: vi.fn(async () => [flow]),
    hasRealConversation: vi.fn(async () => true),
    sendPlan: vi.fn(async () => opts.plan),
    lastInboundAt: vi.fn(async () => opts.lastInboundAt),
    enqueueFirstStep: vi.fn(async (i: EnqueueInput) => {
      encolados.push(i);
      return true;
    }),
    logSkip: vi.fn(async (i: { reason: string }) => {
      omitidos.push(i);
    }),
  } as unknown as TriggerStore;
  return { s, encolados, omitidos };
}

describe("ad_referral con contacto nuevo — lastInboundAt antes de evaluar el flujo", () => {
  it("SIN la marca (null, como pasaba) un primer paso de texto se descarta por window_closed", async () => {
    const t = store({ lastInboundAt: null, plan: planTexto });
    expect(await emitAdReferral(input, t.s, () => true, ctx, () => NOW, jerarquia)).toBe(0);
    expect(t.encolados).toHaveLength(0);
    expect(t.omitidos.map((o) => o.reason)).toEqual(["window_closed"]);
  });

  it("CON la marca del mensaje que acaba de llegar, el flujo de texto se encola", async () => {
    const t = store({ lastInboundAt: NOW, plan: planTexto });
    expect(await emitAdReferral(input, t.s, () => true, ctx, () => NOW, jerarquia)).toBe(1);
    expect(t.encolados.map((e) => e.flowId)).toEqual(["fl_1"]);
    expect(t.omitidos).toHaveLength(0);
  });

  it("una plantilla como primer paso nunca depende de la ventana", async () => {
    const t = store({ lastInboundAt: null, plan: planPlantilla });
    expect(await emitAdReferral(input, t.s, () => true, ctx, () => NOW, jerarquia)).toBe(1);
  });

  it("la marca no basta si el cliente escribió hace más de 24 h (ventana cerrada de verdad)", async () => {
    const t = store({ lastInboundAt: new Date(NOW.getTime() - 25 * 3_600_000), plan: planTexto });
    expect(await emitAdReferral(input, t.s, () => true, ctx, () => NOW, jerarquia)).toBe(0);
    expect(t.omitidos.map((o) => o.reason)).toEqual(["window_closed"]);
  });

  it("la ingesta marca lastInboundAt (monótono) ANTES de registrar el anuncio", () => {
    const src = readFileSync(join(process.cwd(), "src/server/inbox/ingest.ts"), "utf8");
    const marca = src.indexOf("greatest(coalesce(");
    const registro = src.indexOf("await registrarAnuncioDeOrigen(");
    expect(marca).toBeGreaterThan(0);
    expect(registro).toBeGreaterThan(0);
    expect(marca).toBeLessThan(registro);
    // Y solo para mensajes con anuncio: la marca vive dentro del `if (input.anuncio)`.
    expect(src.lastIndexOf("if (input.anuncio)", marca)).toBeGreaterThan(0);
    expect(src.lastIndexOf("if (input.anuncio)", marca)).toBeLessThan(marca);
  });

  it("la marca codifica el Date con sql.param y su fallo no se calla (el comportamiento real: ad-referral-tardio-live)", () => {
    const src = readFileSync(join(process.cwd(), "src/server/inbox/ingest.ts"), "utf8");
    const desde = src.indexOf("greatest(coalesce(");
    const bloque = src.slice(desde, src.indexOf("await registrarAnuncioDeOrigen(", desde));
    // Sin `${entranteEn}` crudo dentro del SQL: el driver no sabe serializar un Date sin el codificador de la columna.
    expect(bloque).not.toMatch(/\$\{entranteEn\}/);
    expect(bloque).toContain("sql.param(entranteEn, schema.conversation.lastInboundAt)");
    expect(bloque).not.toContain("catch(() => undefined)");
    expect(bloque).toContain("console.warn");
  });
});

/* ─── 2. Capa de servidor: qué espera el agente según la cola del contacto ─── */

type Filas = Record<string, unknown>[];
const respuestas: (Filas | Error)[] = [];
const consultas = vi.fn();

vi.mock("@/lib/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/db")>();
  const cadena = (resultado: Filas | Error) => {
    const c: Record<string, unknown> = {};
    for (const m of ["from", "innerJoin", "where", "limit"]) c[m] = () => c;
    c.then = (ok: (v: Filas) => unknown, ko: (e: unknown) => unknown) =>
      (resultado instanceof Error ? Promise.reject(resultado) : Promise.resolve(resultado)).then(ok, ko);
    return c;
  };
  return {
    ...real,
    getDb: () => ({
      select: () => {
        consultas();
        return cadena(respuestas.shift() ?? []);
      },
    }),
  };
});

const { esperaPorAutomatizacion } = await import("@/server/ai/automation-priority");

const conv = (isTest = false) => [{ organizationId: "org_1", contactId: "ct_1", isTest }];
/** 0117 — La consulta de ejecuciones que retienen al agente va ANTES que la de la cola: sin ellas, la cola decide. */
const SIN_CORRIDAS: Filas = [];
const corrida = (edadMs: number) => [{ startedAt: new Date(NOW.getTime() - edadMs) }];
const tarea = (ms: number) => [{ scheduledFor: new Date(NOW.getTime() + ms) }];

describe("esperaPorAutomatizacion (capa de servidor)", () => {
  beforeEach(() => {
    respuestas.length = 0;
    consultas.mockClear();
  });

  it("con una tarea del flujo pendiente o en curso (toca ya) el agente espera un paso", async () => {
    respuestas.push(conv(), SIN_CORRIDAS, tarea(0));
    expect(await esperaPorAutomatizacion("cv_1", 0, NOW)).toEqual({ esperar: true, enMs: AUTOMATIZACION_PASO_MS });
  });

  it("con el flujo pausado o inexistente (sin tareas) el agente no espera: responde tras su agrupado", async () => {
    respuestas.push(conv(), SIN_CORRIDAS, []);
    expect(await esperaPorAutomatizacion("cv_1", 0, NOW)).toEqual({ esperar: false });
  });

  it("el Laboratorio (is_test) nunca espera y ni siquiera mira la cola", async () => {
    respuestas.push(conv(true), tarea(0));
    expect(await esperaPorAutomatizacion("cv_1", 0, NOW)).toEqual({ esperar: false });
    expect(consultas).toHaveBeenCalledTimes(1);
  });

  it("0117 — un flujo con «el agente espera» en marcha retiene al agente y NI MIRA la cola ni gasta su tope", async () => {
    respuestas.push(conv(), corrida(2_000));
    expect(await esperaPorAutomatizacion("cv_1", AUTOMATIZACION_ESPERA_MAX_MS, NOW)).toMatchObject({ esperar: true, retencion: true });
    expect(consultas).toHaveBeenCalledTimes(2);
  });

  it("0117 — si la ejecución ya pasó de 10 minutos no retiene y decide la cola", async () => {
    respuestas.push(conv(), corrida(11 * 60_000), []);
    expect(await esperaPorAutomatizacion("cv_1", 0, NOW)).toEqual({ esperar: false });
  });

  it("0117 — si la consulta de ejecuciones falla, fallo seguro: el agente habla", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    respuestas.push(conv(), new Error("db caída"));
    expect(await esperaPorAutomatizacion("cv_1", 0, NOW)).toEqual({ esperar: false });
    err.mockRestore();
  });

  it("una conversación que no existe: el agente no espera", async () => {
    respuestas.push([]);
    expect(await esperaPorAutomatizacion("cv_x", 0, NOW)).toEqual({ esperar: false });
  });

  it("alcanzado el tope de espera el agente habla aunque la cola siga con tareas", async () => {
    respuestas.push(conv(), SIN_CORRIDAS, tarea(0));
    expect(await esperaPorAutomatizacion("cv_1", AUTOMATIZACION_ESPERA_MAX_MS, NOW)).toEqual({ esperar: false });
  });

  it("si la consulta a la cola falla, fallo seguro: el agente habla (nunca queda mudo)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    respuestas.push(conv(), SIN_CORRIDAS, new Error("db caída"));
    expect(await esperaPorAutomatizacion("cv_1", 0, NOW)).toEqual({ esperar: false });
    err.mockRestore();
  });

  it("cuando el flujo termina de hablar (la cola queda vacía) el agente continúa sin esperar más", async () => {
    respuestas.push(conv(), SIN_CORRIDAS, tarea(-1_000)); // el flujo aún habla
    const primero = await esperaPorAutomatizacion("cv_1", 0, NOW);
    expect(primero.esperar).toBe(true);
    respuestas.push(conv(), SIN_CORRIDAS, []); // ya habló
    expect(await esperaPorAutomatizacion("cv_1", AUTOMATIZACION_PASO_MS, NOW)).toEqual({ esperar: false });
  });
});
