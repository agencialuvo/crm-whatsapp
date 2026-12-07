import { beforeEach, describe, expect, it, vi } from "vitest";

const revalidarTurno = vi.fn();
const isConversationSilenced = vi.fn();
vi.mock("@/server/ai/turn-guard", () => ({ revalidarTurno }));
vi.mock("@/server/ai/ignored", () => ({ isConversationSilenced }));

const input = { organizationId: "org_1", conversationId: "cv_1", desde: new Date() };
let revalidarEntrega: typeof import("@/server/ai/entrega-guard").revalidarEntrega;

beforeEach(async () => {
  ({ revalidarEntrega } = await import("@/server/ai/entrega-guard"));
  revalidarTurno.mockReset().mockResolvedValue({ ok: true });
  isConversationSilenced.mockReset().mockResolvedValue(false);
});

describe("A4 — revalidarEntrega", () => {
  it("vigente y sin ignorar: ok", async () => {
    expect(await revalidarEntrega(input)).toEqual({ ok: true });
    expect(revalidarTurno).toHaveBeenCalledWith(input);
  });

  it("una persona contestó (o traspaso): corta con su motivo y no mira la lista", async () => {
    revalidarTurno.mockResolvedValue({ ok: false, motivo: "persona_respondio" });
    expect(await revalidarEntrega(input)).toEqual({ ok: false, motivo: "persona_respondio" });
    expect(isConversationSilenced).not.toHaveBeenCalled();
  });

  it("el número pasó a ignorado mientras tanto: corta", async () => {
    isConversationSilenced.mockResolvedValue(true);
    expect(await revalidarEntrega(input)).toEqual({ ok: false, motivo: "numero_ignorado" });
  });

  it("falla la consulta de vigencia: corta", async () => {
    revalidarTurno.mockResolvedValue({ ok: false, motivo: "error_consulta" });
    expect((await revalidarEntrega(input)).ok).toBe(false);
  });

  it("falla la consulta de la lista: corta y no lanza", async () => {
    const consola = vi.spyOn(console, "error").mockImplementation(() => {});
    isConversationSilenced.mockRejectedValue(new Error("db"));
    expect(await revalidarEntrega(input)).toEqual({ ok: false, motivo: "error_consulta" });
    consola.mockRestore();
  });
});
