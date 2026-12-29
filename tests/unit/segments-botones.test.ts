import { describe, expect, it, vi } from "vitest";
import {
  BOTON_ID,
  botonesDeComponentes,
  componentesDeBotones,
  normalizarRotulo,
  payloadDeBoton,
  porcentaje,
  respuestaDeBoton,
  tieneBotonesDeSeguimiento,
} from "@/lib/segments/botones";
import { motivoOmisionTexto } from "@/lib/segments/campana";
import { intentFromButtonId } from "@/server/automation/reply";
import { onInboundCampaignReply, type RespuestaCampanaDeps } from "@/server/segments/respuestas";
import { decidirEnvio } from "@/server/segments/campanas";

describe("respuestaDeBoton: qué botón tocó", () => {
  it("por el id que enviamos en el payload", () => {
    expect(respuestaDeBoton({ buttonId: "seg_si", text: "lo que sea" })).toBe("si");
    expect(respuestaDeBoton({ buttonId: "SEG_NO" })).toBe("no");
  });
  it("de respaldo, por el rótulo (plantilla enviada sin payload: Meta devuelve el rótulo)", () => {
    expect(respuestaDeBoton({ buttonId: "Sí, agendar", text: "Sí, agendar" })).toBe("si");
    expect(respuestaDeBoton({ buttonId: "No por ahora", text: "No por ahora" })).toBe("no");
    expect(respuestaDeBoton({ buttonId: "btn_1", text: "¡SI, AGENDAR!" })).toBe("si");
    expect(respuestaDeBoton({ buttonId: "btn_2", text: "no por ahora." })).toBe("no");
  });
  it("lo tecleado NO es una respuesta de botón, aunque diga «sí»", () => {
    expect(respuestaDeBoton({ text: "Sí, agendar" })).toBeNull();
    expect(respuestaDeBoton({ buttonId: null, text: "no por ahora" })).toBeNull();
    expect(respuestaDeBoton({ buttonId: "  ", text: "sí" })).toBeNull();
  });
  it("otro botón (de otra plantilla) no cuenta", () => {
    expect(respuestaDeBoton({ buttonId: "confirmed", text: "Confirmo" })).toBeNull();
    expect(respuestaDeBoton({ buttonId: "Más información", text: "Más información" })).toBeNull();
  });
  it("normalizarRotulo quita acentos, signos y mayúsculas", () => {
    expect(normalizarRotulo("¡Sí,  Agendar!")).toBe("si agendar");
  });
});

describe("la plantilla con botones: lo que dice Meta y lo que enviamos", () => {
  const componentes = [
    { type: "BODY", text: "Hola {{1}}" },
    {
      type: "BUTTONS",
      buttons: [
        { type: "QUICK_REPLY", text: "Sí, agendar" },
        { type: "URL", text: "Ver sitio", url: "https://x.com" },
        { type: "QUICK_REPLY", text: "No por ahora" },
      ],
    },
  ];
  it("lee solo los botones de respuesta rápida, en orden", () => {
    expect(botonesDeComponentes(componentes)).toEqual([{ text: "Sí, agendar" }, { text: "No por ahora" }]);
  });
  it("es tolerante: sin botones o con forma rara devuelve []", () => {
    expect(botonesDeComponentes(undefined)).toEqual([]);
    expect(botonesDeComponentes([{ type: "BODY", text: "x" }])).toEqual([]);
    expect(botonesDeComponentes([{ type: "BUTTONS", buttons: "no" }])).toEqual([]);
    expect(botonesDeComponentes([null, 3, { type: "BUTTONS", buttons: [null, { type: "QUICK_REPLY" }] }])).toEqual([]);
  });
  it("cada botón sale con su payload: los de seguimiento con su id, los demás con su rótulo", () => {
    expect(payloadDeBoton("Sí, agendar")).toBe(BOTON_ID.si);
    expect(payloadDeBoton("No por ahora")).toBe(BOTON_ID.no);
    expect(payloadDeBoton("Más información")).toBe("Más información");
    expect(componentesDeBotones([{ text: "Sí, agendar" }, { text: "No por ahora" }])).toEqual([
      { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "seg_si" }] },
      { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "seg_no" }] },
    ]);
    expect(componentesDeBotones([])).toEqual([]);
  });
  it("sabe si la plantilla trae los dos botones de seguimiento", () => {
    expect(tieneBotonesDeSeguimiento([{ text: "Sí, agendar" }, { text: "No por ahora" }])).toBe(true);
    expect(tieneBotonesDeSeguimiento([{ text: "Sí, agendar" }])).toBe(false);
    expect(tieneBotonesDeSeguimiento(null)).toBe(false);
  });
});

describe("un `wait_reply` también se reanuda con estos botones", () => {
  it("«Sí, agendar» → confirmed y «No por ahora» → declined; los ids de intención de siempre no cambian", () => {
    expect(intentFromButtonId("seg_si")).toBe("confirmed");
    expect(intentFromButtonId("seg_no")).toBe("declined");
    expect(intentFromButtonId("reschedule")).toBe("reschedule");
    expect(intentFromButtonId("btn_x")).toBeNull();
  });
});

describe("onInboundCampaignReply: registra el botón y nunca lanza", () => {
  const base = { organizationId: "o", contactId: "c", text: "Sí, agendar", buttonId: "seg_si" };
  const deps = (over: Partial<RespuestaCampanaDeps> = {}): RespuestaCampanaDeps => ({
    enabled: () => true,
    now: () => new Date("2026-12-01T15:00:00Z"),
    registrar: vi.fn(async () => ({ campaignId: "scp_1" })),
    ...over,
  });
  it("un botón de seguimiento se registra con la respuesta que corresponde", async () => {
    const d = deps();
    expect(await onInboundCampaignReply(base, d)).toBe("si");
    expect(d.registrar).toHaveBeenCalledWith({ organizationId: "o", contactId: "c", respuesta: "si", ahora: new Date("2026-12-01T15:00:00Z") });
    expect(await onInboundCampaignReply({ ...base, text: "No por ahora", buttonId: "seg_no" }, deps())).toBe("no");
  });
  it("sin botón, con la función apagada o sin campaña a la que responder: no registra", async () => {
    const d = deps();
    expect(await onInboundCampaignReply({ ...base, buttonId: null }, d)).toBeNull();
    expect(d.registrar).not.toHaveBeenCalled();
    expect(await onInboundCampaignReply(base, deps({ enabled: () => false }))).toBeNull();
    expect(await onInboundCampaignReply(base, deps({ registrar: async () => null }))).toBeNull();
  });
  it("si la base falla, no lanza", async () => {
    const e = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(
      await onInboundCampaignReply(
        base,
        deps({
          registrar: async () => {
            throw new Error("caída");
          },
        })
      )
    ).toBeNull();
    e.mockRestore();
  });
});

describe("«No por ahora» frena la siguiente campaña (sin ser una baja)", () => {
  const ahora = new Date("2026-12-01T15:00:00Z");
  const h = {
    contactId: "1",
    channel: "whatsapp" as const,
    waIdentity: "51980000001",
    phone: "51980000001",
    waUserId: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    optedOutAt: null,
    consentAt: null,
    convId: "cv_1",
    ultimoEntrante: new Date(ahora.getTime() - 72 * 3_600_000),
    tienePrueba: false,
    campanaReciente: false,
  };
  const c = { ignoradas: new Set<string>(), bajas: new Set<string>(), ahora, modo: "plantilla" as const, exigirConsentimiento: false, flujoAbreChat: true };
  it("quien dijo «No por ahora» hace poco no recibe otra campaña", () => {
    expect(decidirEnvio({ ...h, dijoNoReciente: true }, c)).toEqual({ ok: false, motivo: "declined_recently" });
    expect(decidirEnvio({ ...h, dijoNoReciente: false }, c)).toMatchObject({ ok: true });
    expect(motivoOmisionTexto("declined_recently")).toBe("Respondió «No por ahora» hace poco");
  });
  it("una baja sigue mandando sobre todo", () => {
    expect(decidirEnvio({ ...h, optedOutAt: ahora, dijoNoReciente: true }, c)).toEqual({ ok: false, motivo: "opted_out" });
  });
});

describe("porcentaje", () => {
  it("no divide por cero ni pasa de 100", () => {
    expect(porcentaje(1, 0)).toBe(0);
    expect(porcentaje(0, 10)).toBe(0);
    expect(porcentaje(1, 3)).toBe(33);
    expect(porcentaje(5, 3)).toBe(100);
  });
});
