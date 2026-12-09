import { describe, expect, it, vi } from "vitest";
import { botonIdEntrante, contenidoEntrante } from "@/server/inbox/ingest";
import type { WebhookMessage } from "@/server/inbox/webhook";
import { intentFromButtonId, onInboundReply, type ReplyDeps } from "@/server/automation/reply";

/**
 * Paso 4 de botones: el `id` del botón tocado viaja hasta la espera de respuesta y la resuelve sin LLM cuando es una
 * intención conocida; si no, todo cae al clasificador de texto de siempre. Con dobles, sin base ni red.
 */

const base = { from: "16505551234", id: "wamid.x", timestamp: "1750025136" };
const interactivo = (id: string, title: string): WebhookMessage => ({
  ...base,
  type: "interactive",
  interactive: { type: "button_reply", button_reply: { id, title } },
});

describe("botonIdEntrante / contenidoEntrante", () => {
  it("conserva el id del botón interactivo y el texto sigue siendo el rótulo", () => {
    const msg = interactivo("confirmed", "Sí, confirmo");
    expect(botonIdEntrante(msg)).toBe("confirmed");
    expect(contenidoEntrante(msg)).toEqual({ type: "text", text: "Sí, confirmo" });
  });

  it("botón de plantilla: el payload es el id", () => {
    const msg: WebhookMessage = { ...base, type: "button", button: { payload: "declined", text: "No" } };
    expect(botonIdEntrante(msg)).toBe("declined");
    expect(contenidoEntrante(msg)).toEqual({ type: "text", text: "No" });
  });

  it("texto libre y fila de lista no traen id de botón", () => {
    expect(botonIdEntrante({ ...base, type: "text", text: { body: "hola" } })).toBeNull();
    const lista: WebhookMessage = {
      ...base,
      type: "interactive",
      interactive: { type: "list_reply", list_reply: { id: "confirmed", title: "Fila" } },
    };
    expect(botonIdEntrante(lista)).toBeNull();
  });
});

describe("intentFromButtonId", () => {
  it.each([
    ["confirmed", "confirmed"],
    [" Declined ", "declined"],
    ["reschedule", "reschedule"],
    ["other", "other"],
  ])("«%s» → %s", (id, intent) => expect(intentFromButtonId(id)).toBe(intent));

  it.each([["btn_1"], [""], [null], [undefined], ["confirmed2"]])("%j no es una intención", (id) => {
    expect(intentFromButtonId(id as string | null | undefined)).toBeNull();
  });
});

function setup(over: Partial<ReplyDeps> = {}) {
  const logs: Record<string, unknown>[] = [];
  const deps: ReplyDeps = {
    enabled: () => true,
    waitingRuns: vi.fn(async () => [{ id: "arn_1", flowId: "aut_1", currentStepId: "stp_1" }]),
    flowActive: vi.fn(async () => true),
    cancelRun: vi.fn(async () => true),
    stepConfig: vi.fn(async () => ({})),
    classify: vi.fn(async () => ({ intent: "other" as const, source: "fallback" as const })),
    resolve: vi.fn(async () => ({ resolved: true, stepId: "stp_1", nextQueueId: "que_2", bookingId: "bk_1" })),
    confirm: vi.fn(async () => ({})),
    log: vi.fn(async (e) => void logs.push(e.metadata)),
    ...over,
  };
  return { deps, logs };
}
const ev = { organizationId: "org_1", contactId: "ct_1", text: "Sí, confirmo", messageId: "msg_1" };

describe("onInboundReply con botón", () => {
  it("un botón con id de intención resuelve la espera sin clasificar", async () => {
    const t = setup();
    expect(await onInboundReply({ ...ev, buttonId: "confirmed" }, t.deps)).toBe(1);
    expect(t.deps.classify).not.toHaveBeenCalled();
    expect(t.deps.resolve).toHaveBeenCalledWith({ organizationId: "org_1", runId: "arn_1", handle: "confirmed" });
    expect(t.deps.confirm).toHaveBeenCalledWith("org_1", "bk_1");
    expect(t.logs[0]).toMatchObject({ handle: "confirmed", source: "button", buttonId: "confirmed", messageId: "msg_1" });
  });

  it("el id manda aunque el rótulo diga otra cosa (determinista)", async () => {
    const t = setup();
    await onInboundReply({ ...ev, text: "Quizá", buttonId: "declined" }, t.deps);
    expect(t.deps.resolve).toHaveBeenCalledWith(expect.objectContaining({ handle: "declined" }));
    expect(t.deps.confirm).not.toHaveBeenCalled();
  });

  it("un id desconocido cae al clasificador de texto", async () => {
    const t = setup({ classify: vi.fn(async () => ({ intent: "confirmed" as const, source: "rules" as const })) });
    await onInboundReply({ ...ev, buttonId: "btn_raro" }, t.deps);
    expect(t.deps.classify).toHaveBeenCalledWith("Sí, confirmo", "org_1");
    expect(t.deps.resolve).toHaveBeenCalledWith(expect.objectContaining({ handle: "confirmed" }));
    expect(t.logs[0]).toMatchObject({ source: "rules" });
    expect(t.logs[0]).not.toHaveProperty("buttonId");
  });

  it("sin espera activa no hace nada, ni clasifica", async () => {
    const t = setup({ waitingRuns: vi.fn(async () => []) });
    expect(await onInboundReply({ ...ev, buttonId: "confirmed" }, t.deps)).toBe(0);
    expect(t.deps.classify).not.toHaveBeenCalled();
    expect(t.deps.resolve).not.toHaveBeenCalled();
  });

  it("texto libre sin botón sigue el camino de siempre", async () => {
    const t = setup();
    await onInboundReply({ ...ev, text: "hola" }, t.deps);
    expect(t.deps.classify).toHaveBeenCalledWith("hola", "org_1");
    expect(t.deps.resolve).toHaveBeenCalledWith(expect.objectContaining({ handle: "other" }));
  });

  it("un flujo apagado cancela la ejecución aunque venga un botón", async () => {
    const t = setup({ flowActive: vi.fn(async () => false) });
    expect(await onInboundReply({ ...ev, buttonId: "confirmed" }, t.deps)).toBe(0);
    expect(t.deps.cancelRun).toHaveBeenCalledWith("org_1", "arn_1", "flow_inactive");
  });
});
