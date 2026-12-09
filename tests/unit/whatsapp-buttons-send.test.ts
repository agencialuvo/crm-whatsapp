import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Botones de WhatsApp — el envío (`sendInteractive`) con dobles: sin base de datos ni red. Lo que se afirma: el
 * payload que llega a Graph, el registro del mensaje (tipo, texto y `media_asset`), el rechazo fuera de WhatsApp y el
 * control del largo del cuerpo ya renderizado.
 */

const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  inserted: [] as Record<string, unknown>[],
  graph: vi.fn(),
  enviar: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  getEnv: () => ({ META_GRAPH_BASE_URL: "http://graph.test", META_GRAPH_API_VERSION: "v99.0" }),
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db")>();
  const chain = (): Record<string, unknown> => {
    const c: Record<string, unknown> = {};
    c.from = () => c;
    c.innerJoin = () => c;
    c.where = () => c;
    c.limit = async () => h.rows;
    return c;
  };
  return {
    ...original,
    getDb: () => ({
      select: () => chain(),
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          h.inserted.push(v);
          return { returning: async () => [{ ...v }] };
        },
      }),
    }),
  };
});

vi.mock("@/lib/meta/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/meta/client")>();
  return { ...original, graphRequest: h.graph };
});

vi.mock("@/server/whatsapp/credentials", () => ({
  getCredentialsByOrg: async () => ({ organizationId: "org_1", phoneNumberId: "pn_1", token: "tok", status: "connected" }),
  markReconnectRequired: async () => undefined,
}));

vi.mock("@/server/instagram/credentials", () => ({
  getInstagramCredentialsByOrg: async () => ({ status: "connected", accountId: "ig_1", token: "t" }),
  markInstagramReconnectRequired: async () => undefined,
}));

vi.mock("@/server/channels/enabled", () => ({ isChannelEnabled: () => true }));

// El registro del envío (041) se simula: llama al transporte y devuelve el id, como haría el real.
vi.mock("@/server/inbox/outbox", () => ({
  enviarYRegistrar: async (arg: { enviar: () => Promise<string> }) => {
    h.enviar(arg);
    await arg.enviar();
    return { messageId: "msg_1" };
  },
}));

const { sendInteractive, SendError } = await import("@/server/inbox/send");

const buttons = [
  { id: "confirm", label: "Confirmo" },
  { id: "resched", label: "Reagendar" },
];

function conversation(channel: "whatsapp" | "instagram") {
  return [
    {
      conversation: {
        id: "cv_1",
        organizationId: "org_1",
        channel,
        isTest: false,
        lastInboundAt: new Date(Date.now() - 60 * 60_000),
      },
      contact: { phone: "5215512345678", waUserId: null, waIdentity: channel === "instagram" ? "ig:123" : "5215512345678" },
    },
  ];
}

beforeEach(() => {
  h.rows = conversation("whatsapp");
  h.inserted.length = 0;
  h.graph.mockReset();
  h.graph.mockResolvedValue({ messages: [{ id: "wamid.X" }] });
  h.enviar.mockReset();
});

describe("sendInteractive", () => {
  it("manda a Graph el payload interactivo exacto", async () => {
    const r = await sendInteractive({ conversationId: "cv_1", organizationId: "org_1", body: "  ¿Vienes mañana?  ", buttons, automatico: true });
    expect(r).toEqual({ messageId: "msg_1" });
    expect(h.graph).toHaveBeenCalledTimes(1);
    const [path, opts] = h.graph.mock.calls[0]!;
    expect(path).toBe("pn_1/messages");
    expect(opts.method).toBe("POST");
    expect(opts.body).toMatchObject({
      messaging_product: "whatsapp",
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "¿Vienes mañana?" },
        action: {
          buttons: [
            { type: "reply", reply: { id: "confirm", title: "Confirmo" } },
            { type: "reply", reply: { id: "resched", title: "Reagendar" } },
          ],
        },
      },
    });
    expect(opts.body.to ?? opts.body.recipient).toBeTruthy();
  });

  it("guarda el mensaje como interactive con el cuerpo y un media_asset con los botones (sin migración)", async () => {
    await sendInteractive({ conversationId: "cv_1", organizationId: "org_1", body: "¿Vienes?", buttons, automatico: true });
    expect(h.inserted[0]).toMatchObject({
      organizationId: "org_1",
      kind: "interactive",
      payload: { body: "¿Vienes?", buttons },
      fetchStatus: "available",
    });
    const arg = h.enviar.mock.calls[0]![0];
    expect(arg.automatico).toBe(true);
    expect(arg.fila).toMatchObject({ type: "interactive", text: "¿Vienes?", origin: "automation" });
    expect(arg.fila.media.kind).toBe("interactive");
  });

  it("una persona que lo manda a mano queda como operator", async () => {
    await sendInteractive({ conversationId: "cv_1", organizationId: "org_1", body: "Hola", buttons });
    expect(h.enviar.mock.calls[0]![0].fila.origin).toBe("operator");
  });

  it("rechaza un canal que no es WhatsApp y no llama a Graph ni guarda nada", async () => {
    h.rows = conversation("instagram");
    const err = await sendInteractive({ conversationId: "cv_1", organizationId: "org_1", body: "Hola", buttons }).then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(SendError);
    expect((err as Error).message).toMatch(/no admite botones/);
    expect(h.graph).not.toHaveBeenCalled();
    expect(h.inserted).toHaveLength(0);
  });

  it("rechaza el cuerpo de más de 1024 caracteres con text_too_long, antes de tocar nada", async () => {
    const err = await sendInteractive({
      conversationId: "cv_1",
      organizationId: "org_1",
      body: "x".repeat(1025),
      buttons,
    }).then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(SendError);
    expect((err as InstanceType<typeof SendError>).code).toBe("text_too_long");
    expect(h.graph).not.toHaveBeenCalled();
    expect(h.inserted).toHaveLength(0);
  });

  it("acepta exactamente 1024 caracteres", async () => {
    await expect(
      sendInteractive({ conversationId: "cv_1", organizationId: "org_1", body: "x".repeat(1024), buttons })
    ).resolves.toEqual({ messageId: "msg_1" });
  });

  it("rechaza botones inválidos (más de 3, id repetido) sin llamar a Graph", async () => {
    const cuatro = ["a", "b", "c", "d"].map((x) => ({ id: x, label: x }));
    for (const bad of [cuatro, [{ id: "a", label: "Sí" }, { id: "a", label: "No" }], []]) {
      const err = await sendInteractive({ conversationId: "cv_1", organizationId: "org_1", body: "Hola", buttons: bad }).then(
        () => null,
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(SendError);
    }
    expect(h.graph).not.toHaveBeenCalled();
  });

  it("fuera de la ventana de 24 h falla con window_closed", async () => {
    h.rows = [
      {
        ...conversation("whatsapp")[0]!,
        conversation: { ...conversation("whatsapp")[0]!.conversation, lastInboundAt: new Date(Date.now() - 30 * 3_600_000) },
      },
    ];
    const err = await sendInteractive({ conversationId: "cv_1", organizationId: "org_1", body: "Hola", buttons }).then(
      () => null,
      (e: unknown) => e
    );
    expect((err as InstanceType<typeof SendError>).code).toBe("window_closed");
    expect(h.graph).not.toHaveBeenCalled();
  });
});
