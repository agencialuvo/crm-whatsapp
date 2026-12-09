import { describe, expect, it } from "vitest";
import { decideSend, OUT_OF_WINDOW_ERROR, sendWhatsappConfigSchema } from "@/lib/automation";
import { analyzeSendPlan } from "@/lib/automation-reach";
import { parseStepConfig, stepCreateSchema } from "@/lib/automation-schemas";
import { WA_BUTTON_BODY_MAX } from "@/lib/whatsapp-buttons";

const buttons = [
  { id: "confirm", label: "Confirmo" },
  { id: "resched", label: "Reagendar" },
];

describe("send_whatsapp con botones: configuración", () => {
  it("acepta mensaje con 1 a 3 botones", () => {
    for (const n of [1, 2, 3]) {
      const b = Array.from({ length: n }, (_, i) => ({ id: `b${i}`, label: `Opción ${i}` }));
      expect(sendWhatsappConfigSchema.safeParse({ content: "¿Vienes?", buttons: b }).success).toBe(true);
    }
  });

  it("conserva los botones al validar", () => {
    const r = sendWhatsappConfigSchema.safeParse({ name: "Aviso", content: "¿Vienes?", buttons });
    expect(r.success && r.data.buttons).toEqual(buttons);
  });

  it("rechaza botones junto con una plantilla", () => {
    const r = sendWhatsappConfigSchema.safeParse({ content: "Hola", templateId: "tpl_1", buttons });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.some((i) => i.path[0] === "buttons")).toBe(true);
    expect(sendWhatsappConfigSchema.safeParse({ templateId: "tpl_1", buttons }).success).toBe(false);
  });

  it("rechaza botones sin mensaje de texto", () => {
    expect(sendWhatsappConfigSchema.safeParse({ buttons }).success).toBe(false);
  });

  it("limita el mensaje a 1024 caracteres solo cuando lleva botones", () => {
    const largo = "x".repeat(WA_BUTTON_BODY_MAX + 1);
    const r = sendWhatsappConfigSchema.safeParse({ content: largo, buttons });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.some((i) => i.path[0] === "content")).toBe(true);
    expect(sendWhatsappConfigSchema.safeParse({ content: "x".repeat(WA_BUTTON_BODY_MAX), buttons }).success).toBe(true);
    // Sin botones el tope sigue siendo el de siempre (4096).
    expect(sendWhatsappConfigSchema.safeParse({ content: largo }).success).toBe(true);
    expect(sendWhatsappConfigSchema.safeParse({ content: "x".repeat(4097) }).success).toBe(false);
  });

  it("rechaza botones inválidos: 0, más de 3, id duplicado, etiqueta larga", () => {
    const base = { content: "Hola" };
    expect(sendWhatsappConfigSchema.safeParse({ ...base, buttons: [] }).success).toBe(false);
    const cuatro = ["a", "b", "c", "d"].map((x) => ({ id: x, label: x }));
    expect(sendWhatsappConfigSchema.safeParse({ ...base, buttons: cuatro }).success).toBe(false);
    expect(
      sendWhatsappConfigSchema.safeParse({ ...base, buttons: [{ id: "a", label: "Sí" }, { id: "a", label: "No" }] }).success
    ).toBe(false);
    expect(sendWhatsappConfigSchema.safeParse({ ...base, buttons: [{ id: "a", label: "x".repeat(21) }] }).success).toBe(false);
  });

  it("los pasos guardados sin `buttons` siguen siendo válidos", () => {
    expect(sendWhatsappConfigSchema.safeParse({ content: "Hola {{name}}" }).success).toBe(true);
    expect(sendWhatsappConfigSchema.safeParse({ templateId: "tpl_1", variables: ["{{name}}"] }).success).toBe(true);
    expect(sendWhatsappConfigSchema.safeParse({ name: "Saludo", content: "Hola", templateId: "tpl_1" }).success).toBe(true);
    expect(sendWhatsappConfigSchema.safeParse({}).success).toBe(false);
    const r = sendWhatsappConfigSchema.safeParse({ content: "Hola" });
    expect(r.success && "buttons" in r.data).toBe(false);
  });

  it("la vía de guardado (parseStepConfig y stepCreateSchema) conserva y valida los botones", () => {
    const ok = parseStepConfig("send_whatsapp", { content: "Hola", buttons });
    expect(ok.ok && ok.value.buttons).toEqual(buttons);
    expect(parseStepConfig("send_whatsapp", { templateId: "t", content: "Hola", buttons }).ok).toBe(false);
    expect(stepCreateSchema.safeParse({ stepType: "send_whatsapp", config: { content: "Hola", buttons } }).success).toBe(true);
    expect(stepCreateSchema.safeParse({ stepType: "send_whatsapp", config: { content: "Hola", buttons: [] } }).success).toBe(false);
  });
});

describe("send_whatsapp con botones: ventana de 24 h", () => {
  const conBotones = { content: "¿Vienes?", buttons };

  it("dentro de la ventana sale como mensaje libre", () => {
    expect(decideSend({ windowOpen: true, config: conBotones, templateStatus: null })).toEqual({ kind: "text" });
  });

  it("fuera de la ventana falla con el error de siempre (no hay plantilla)", () => {
    expect(decideSend({ windowOpen: false, config: conBotones, templateStatus: null })).toEqual({
      kind: "fail",
      error: OUT_OF_WINDOW_ERROR,
    });
  });

  it("los envíos sin botones no cambian", () => {
    expect(decideSend({ windowOpen: true, config: { content: "Hola" }, templateStatus: null })).toEqual({ kind: "text" });
    expect(decideSend({ windowOpen: false, config: { templateId: "t" }, templateStatus: "approved" })).toEqual({ kind: "template" });
  });
});

describe("send_whatsapp con botones: readiness (plan de envíos)", () => {
  const edges = [{ sourceStepId: "s1", targetStepId: "s2", sourceHandle: "default" }];

  it("un primer mensaje con botones cuenta como texto libre (dispara el aviso de ventana)", () => {
    const plan = analyzeSendPlan([{ id: "s1", stepType: "send_whatsapp", config: { content: "¿Vienes?", buttons } }], [], "s1", () => true);
    expect(plan.first).toEqual({ stepId: "s1", kind: "text", delayMs: 0 });
    expect(plan.sends).toEqual([{ stepId: "s1", kind: "text", templateId: null, templateApproved: false }]);
  });

  it("una plantilla sigue siendo plantilla y el texto con botones sigue siendo texto", () => {
    const plan = analyzeSendPlan(
      [
        { id: "s1", stepType: "send_whatsapp", config: { templateId: "tpl_1" } },
        { id: "s2", stepType: "send_whatsapp", config: { content: "Hola", buttons } },
      ],
      edges,
      "s1",
      (id) => id === "tpl_1"
    );
    expect(plan.first?.kind).toBe("template");
    expect(plan.sends.map((s) => s.kind)).toEqual(["template", "text"]);
  });
});
