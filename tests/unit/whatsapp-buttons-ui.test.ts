import { describe, expect, it } from "vitest";
import { describeStep } from "@/lib/automation-dto";
import { stepCreateSchema } from "@/lib/automation-schemas";
import {
  BUTTON_PRESETS,
  applyPreset,
  buttonLabels,
  buttonsFromConfig,
  nextButtonDraft,
  presetOf,
  summarizeButtons,
  validateButtonDrafts,
} from "@/lib/whatsapp-buttons-ui";
import { intentFromButtonId } from "@/server/automation/reply";

describe("sugerencias de intención", () => {
  it("cada sugerencia es un id que wait_reply reconoce", () => {
    for (const p of BUTTON_PRESETS) expect(intentFromButtonId(p.id)).toBe(p.id);
  });

  it("presetOf distingue sugerencias de ids propios", () => {
    expect(presetOf("confirmed")).toBe("confirmed");
    expect(presetOf(" Declined ")).toBe("declined");
    expect(presetOf("mi_boton")).toBe("custom");
    expect(presetOf("")).toBe("custom");
  });

  it("nextButtonDraft usa la primera intención libre y luego uno vacío propio", () => {
    expect(nextButtonDraft([])).toEqual({ id: "confirmed", label: "Confirmar" });
    expect(nextButtonDraft([{ id: "confirmed", label: "Sí" }])).toEqual({ id: "declined", label: "Rechazar" });
    const all = BUTTON_PRESETS.map((p) => ({ id: p.id, label: p.label }));
    expect(nextButtonDraft(all)).toEqual({ id: "", label: "" });
  });

  it("applyPreset cambia el rótulo solo si era el de la sugerencia anterior o estaba vacío", () => {
    expect(applyPreset({ id: "confirmed", label: "Confirmar" }, "declined")).toEqual({ id: "declined", label: "Rechazar" });
    expect(applyPreset({ id: "confirmed", label: "Sí, voy" }, "declined")).toEqual({ id: "declined", label: "Sí, voy" });
    expect(applyPreset({ id: "", label: "" }, "reschedule")).toEqual({ id: "reschedule", label: "Reagendar" });
  });
});

describe("validateButtonDrafts (en vivo)", () => {
  it("botones correctos no tienen errores", () => {
    expect(validateButtonDrafts([{ id: "confirmed", label: "Sí" }, { id: "declined", label: "No" }])).toEqual([{}, {}]);
  });

  it("marca vacíos y etiqueta de más de 20 caracteres", () => {
    const [a, b] = validateButtonDrafts([{ id: "", label: "" }, { id: "x", label: "a".repeat(21) }]);
    expect(a?.label).toBeTruthy();
    expect(a?.id).toBeTruthy();
    expect(b?.label).toMatch(/20/);
    expect(validateButtonDrafts([{ id: "x", label: "a".repeat(20) }])).toEqual([{}]);
  });

  it("detecta ids y textos repetidos sin distinguir mayúsculas", () => {
    const out = validateButtonDrafts([
      { id: "Confirmed", label: "Sí" },
      { id: "confirmed", label: "sí" },
    ]);
    expect(out[0]?.id).toMatch(/mismo identificador/);
    expect(out[1]?.id).toMatch(/mismo identificador/);
    expect(out[1]?.label).toMatch(/mismo texto/);
  });
});

describe("resumen para describeStep y el lienzo", () => {
  const buttons = [
    { id: "confirmed", label: "Confirmar" },
    { id: "reschedule", label: "Reagendar" },
  ];

  it("buttonsFromConfig ignora formas inválidas y recorta a 3", () => {
    expect(buttonsFromConfig(undefined)).toEqual([]);
    expect(buttonsFromConfig("x")).toEqual([]);
    expect(buttonsFromConfig([null, { id: 1, label: "A" }])).toEqual([{ id: "", label: "A" }]);
    expect(buttonsFromConfig(Array.from({ length: 5 }, (_, i) => ({ id: `i${i}`, label: `L${i}` })))).toHaveLength(3);
  });

  it("describeStep añade los botones al detalle", () => {
    const d = describeStep({ stepType: "send_whatsapp", config: { content: "¿Vienes?", buttons } });
    expect(d.detail).toBe("«¿Vienes?» · Botones: Confirmar · Reagendar");
  });

  it("describeStep no cambia sin botones", () => {
    const d = describeStep({ stepType: "send_whatsapp", config: { content: "Hola" } });
    expect(d.detail).toBe("«Hola»");
    expect(summarizeButtons({ content: "Hola" })).toBeNull();
    expect(buttonLabels({ buttons })).toEqual(["Confirmar", "Reagendar"]);
  });
});

describe("el esquema guarda lo que el editor arma", () => {
  const step = (config: Record<string, unknown>) =>
    stepCreateSchema.safeParse({ stepType: "send_whatsapp", config, positionX: 0, positionY: 0 });

  it("acepta mensaje con 3 botones", () => {
    expect(
      step({ content: "Hola", buttons: [{ id: "confirmed", label: "Sí" }, { id: "declined", label: "No" }, { id: "other", label: "Otro" }] }).success
    ).toBe(true);
  });
  it("rechaza 4 botones y botones con plantilla", () => {
    const four = ["a", "b", "c", "d"].map((x) => ({ id: x, label: x }));
    expect(step({ content: "Hola", buttons: four }).success).toBe(false);
    expect(step({ content: "Hola", templateId: "tpl_1", buttons: [{ id: "a", label: "A" }] }).success).toBe(false);
  });
});
