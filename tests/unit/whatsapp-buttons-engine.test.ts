import { describe, expect, it, vi } from "vitest";
import { processRow, type Deps, type LogInput, type Row, type Step, type Target } from "@/server/automation/engine";

/**
 * Botones de WhatsApp en el motor: el paso `send_whatsapp` con `buttons` sale por `sendInteractive` (dentro de la
 * ventana de 24 h), con el cuerpo ya renderizado; sin botones nada cambia.
 */

const NOW = new Date("2026-11-08T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

const buttons = [
  { id: "confirm", label: "Confirmo" },
  { id: "resched", label: "Reagendar" },
];

const baseRow: Row = {
  id: "que_1",
  organizationId: "org_1",
  flowId: "aut_1",
  contactId: "ct_1",
  stepId: "stp_1",
  attempts: 1,
  maxAttempts: 5,
  bookingId: null,
};

function setup(over: { config?: Record<string, unknown>; target?: Partial<Target>; withInteractive?: boolean; interactiveImpl?: NonNullable<Deps["sendInteractive"]> } = {}) {
  const logs: LogInput[] = [];
  const step: Step = {
    id: "stp_1",
    flowId: "aut_1",
    stepType: "send_whatsapp",
    config: over.config ?? { name: "Aviso", content: "Hola {{name}}, ¿vienes?", buttons },
  };
  const target: Target = {
    conversationId: "cv_1",
    channel: "whatsapp",
    isTest: false,
    lastInboundAt: hoursAgo(1),
    contactName: "Ana",
    ...over.target,
  };
  const sendInteractive = vi.fn(over.interactiveImpl ?? (async () => ({ messageId: "msg_btn" })));
  const deps = {
    now: () => NOW,
    loadStep: vi.fn(async () => step),
    isFlowActive: vi.fn(async () => true),
    loadBooking: vi.fn(async () => null),
    flowTriggerType: vi.fn(async () => "birthday"),
    timezone: vi.fn(async () => "UTC"),
    contactFacts: vi.fn(async () => ({ tagIds: [] as string[], stageId: null as string | null })),
    sendMedia: vi.fn(async () => ({ messageId: "msg_media" })),
    loadMedia: vi.fn(async () => ({ ok: true as const, bytes: 1, mimeType: "image/png", fileName: "a.png" })),
    isOptedOut: vi.fn(async () => false),
    recentAutomaticSends: vi.fn(async () => [] as Date[]),
    defer: vi.fn(async () => {}),
    applyTag: vi.fn(async () => "added" as const),
    moveContactToStage: vi.fn(async (_o: string, _c: string, stageId: string) => ({
      status: "moved" as const,
      toStageId: stageId,
      fromStageId: null as string | null,
    })),
    loadTarget: vi.fn(async () => target),
    templateStatus: vi.fn(async () => null),
    sendText: vi.fn(async () => ({ messageId: "msg_1" })),
    sendTemplate: vi.fn(async () => ({ messageId: "msg_2" })),
    ...(over.withInteractive === false ? {} : { sendInteractive }),
    waMessageIdOf: vi.fn(async (_o: string, id: string) => `wamid.${id}`),
    hasSuccessLog: vi.fn(async () => false),
    writeLog: vi.fn(async (e: LogInput) => void logs.push(e)),
    completeAndAdvance: vi.fn(async () => null),
    markFailed: vi.fn(async () => undefined),
    markCancelled: vi.fn(async () => undefined),
    reschedule: vi.fn(async () => undefined),
  } satisfies Deps;
  return { deps, logs, sendInteractive, run: () => processRow(baseRow, deps) };
}

describe("processRow — paso con botones", () => {
  it("dentro de la ventana envía el mensaje interactivo con el cuerpo renderizado y lo registra", async () => {
    const t = setup();
    expect(await t.run()).toBe("completed");
    expect(t.sendInteractive).toHaveBeenCalledWith({
      organizationId: "org_1",
      conversationId: "cv_1",
      body: "Hola Ana, ¿vienes?",
      buttons,
    });
    expect(t.deps.sendText).not.toHaveBeenCalled();
    expect(t.deps.sendTemplate).not.toHaveBeenCalled();
    expect(t.deps.completeAndAdvance).toHaveBeenCalled();
    expect(t.logs[0]).toMatchObject({ status: "success" });
    expect(t.logs[0]!.metadata).toMatchObject({
      waMessageId: "wamid.msg_btn",
      payload: { mode: "interactive", text: "Hola Ana, ¿vienes?", buttons },
    });
  });

  it("fuera de la ventana falla con out_of_window_requires_template y NO envía", async () => {
    const t = setup({ target: { lastInboundAt: hoursAgo(30) } });
    expect(await t.run()).toBe("failed");
    expect(t.sendInteractive).not.toHaveBeenCalled();
    expect(t.deps.markFailed).toHaveBeenCalledWith(expect.anything(), "out_of_window_requires_template");
  });

  it("si el cuerpo YA renderizado pasa de 1024 caracteres falla con text_too_long y NO envía", async () => {
    // El texto crudo mide 1016 (cabe en la configuración); con un nombre largo, ya renderizado, pasa de 1024.
    const t = setup({
      config: { content: `${"x".repeat(1000)}{{name}}{{name}}`, buttons },
      target: { contactName: "Maximiliano Alejandro" },
    });
    expect(await t.run()).toBe("failed");
    expect(t.sendInteractive).not.toHaveBeenCalled();
    expect(t.deps.markFailed).toHaveBeenCalledWith(expect.anything(), "text_too_long");
    expect(t.logs[0]!.metadata).toMatchObject({ error: "text_too_long", max: 1024 });
  });

  it("un cuerpo que cabe una vez renderizado sí sale", async () => {
    const t = setup({ config: { content: `${"x".repeat(1010)}{{name}}`, buttons } });
    expect(await t.run()).toBe("completed");
    expect(t.sendInteractive).toHaveBeenCalledTimes(1);
  });

  it("sin la dependencia sendInteractive el paso falla a la vista, nunca sale sin botones", async () => {
    const t = setup({ withInteractive: false });
    expect(await t.run()).toBe("failed");
    expect(t.deps.sendText).not.toHaveBeenCalled();
    expect(t.deps.markFailed).toHaveBeenCalledWith(expect.anything(), "interactive_unavailable");
  });

  it("un canal que no es WhatsApp falla como siempre", async () => {
    const t = setup({ target: { channel: "instagram" } });
    expect(await t.run()).toBe("failed");
    expect(t.sendInteractive).not.toHaveBeenCalled();
    expect(t.deps.markFailed).toHaveBeenCalledWith(expect.anything(), "not_whatsapp_channel");
  });

  it("un fallo del envío se trata como cualquier otro (text_too_long no se reintenta)", async () => {
    const err = Object.assign(new Error("largo"), { name: "SendError", code: "text_too_long" });
    const t = setup({
      interactiveImpl: async () => {
        throw err;
      },
    });
    expect(await t.run()).toBe("failed");
    expect(t.deps.reschedule).not.toHaveBeenCalled();
  });

  it("sin botones el paso sigue saliendo como texto (sin regresión)", async () => {
    const t = setup({ config: { content: "Hola {{name}}" } });
    expect(await t.run()).toBe("completed");
    expect(t.deps.sendText).toHaveBeenCalledWith({ organizationId: "org_1", conversationId: "cv_1", text: "Hola Ana" });
    expect(t.sendInteractive).not.toHaveBeenCalled();
    expect(t.logs[0]!.metadata).toMatchObject({ payload: { mode: "text", text: "Hola Ana" } });
  });
});
