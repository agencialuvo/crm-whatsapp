import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Entrega del webhook de WhatsApp: se responde DESPUÉS de guardar mensajes y estados (una falla → 500 y Meta
 * reintenta) y solo los seguimientos (lead, baja, espera de respuesta, agente) van en `after()`.
 */
const env = { META_WEBHOOK_VERIFY_TOKEN: "tok", META_APP_SECRET: undefined };
const afterTasks: Array<() => Promise<void> | void> = [];
const ejecutados: string[] = [];

vi.mock("next/server", () => ({ after: (fn: () => Promise<void> | void) => afterTasks.push(fn) }));
vi.mock("@/lib/env", () => ({ getEnv: () => env }));
vi.mock("@/server/whatsapp/template-events", () => ({ processTemplateStatusValue: vi.fn(async () => {}) }));

const processMessagesValue = vi.fn();
const processEchoesValue = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/server/inbox/ingest", () => ({
  processMessagesValue: (...a: unknown[]) => processMessagesValue(...a),
  processEchoesValue: (...a: unknown[]) => processEchoesValue(...a),
  ejecutarSeguimiento: async (s: { ejecutar: () => Promise<unknown> }) => {
    await s.ejecutar();
  },
}));

const { POST } = await import("@/app/api/webhooks/wa/[webhookToken]/route");

function req(body: unknown) {
  return new Request("http://x/api/webhooks/wa/tok", { method: "POST", body: JSON.stringify(body) });
}
const params = { params: Promise.resolve({ webhookToken: "tok" }) };
const payload = { entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: "p" } } }] }] };

describe("POST /api/webhooks/wa", () => {
  beforeEach(() => {
    afterTasks.length = 0;
    ejecutados.length = 0;
    processMessagesValue.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("guarda antes de responder 200 y deja los seguimientos para after()", async () => {
    processMessagesValue.mockImplementation(async (_v, opts) => {
      opts.diferir({ etiqueta: "turno del agente", mensajeId: "m1", ejecutar: async () => void ejecutados.push("agente") });
    });
    const res = await POST(req(payload), params);
    expect(res.status).toBe(200);
    expect(processMessagesValue).toHaveBeenCalledTimes(1);
    expect(ejecutados).toEqual([]); // aún no corrió: va tras la respuesta
    expect(afterTasks).toHaveLength(1);
    await afterTasks[0]!();
    expect(ejecutados).toEqual(["agente"]);
  });

  it("si guardar falla responde 500 (Meta reintenta) y no se pierde el seguimiento de lo ya guardado", async () => {
    processMessagesValue.mockImplementation(async (_v, opts) => {
      opts.diferir({ etiqueta: "turno del agente", mensajeId: "m1", ejecutar: async () => void ejecutados.push("agente") });
      throw new Error("db caída");
    });
    const res = await POST(req(payload), params);
    expect(res.status).toBe(500);
    expect(afterTasks).toHaveLength(1);
    await afterTasks[0]!();
    expect(ejecutados).toEqual(["agente"]);
  });

  it("un cambio que falla no impide procesar los demás del mismo aviso", async () => {
    processMessagesValue.mockRejectedValueOnce(new Error("boom"));
    const dos = {
      entry: [
        {
          id: "1",
          changes: [
            { field: "messages", value: { metadata: { phone_number_id: "p" } } },
            { field: "smb_message_echoes", value: { metadata: { phone_number_id: "p" } } },
          ],
        },
      ],
    };
    const res = await POST(req(dos), params);
    expect(res.status).toBe(500);
    expect(processEchoesValue).toHaveBeenCalled();
  });

  it("token inválido → 404 sin procesar; body ilegible → 200", async () => {
    const mal = await POST(req(payload), { params: Promise.resolve({ webhookToken: "otro" }) });
    expect(mal.status).toBe(404);
    expect(processMessagesValue).not.toHaveBeenCalled();
    const ilegible = await POST(new Request("http://x", { method: "POST", body: "{no json" }), params);
    expect(ilegible.status).toBe(200);
  });
});
