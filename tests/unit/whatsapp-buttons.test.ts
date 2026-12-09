import { describe, expect, it } from "vitest";
import {
  buildButtonsPayload,
  checkButtonMessage,
  whatsappButtonsSchema,
  WA_BUTTON_BODY_MAX,
  WA_BUTTON_ID_MAX,
  WA_BUTTON_LABEL_MAX,
  WA_BUTTONS_MAX,
} from "@/lib/whatsapp-buttons";

const b = (id: string, label: string) => ({ id, label });

describe("botones de WhatsApp: límites", () => {
  it("usa los límites de WhatsApp", () => {
    expect(WA_BUTTONS_MAX).toBe(3);
    expect(WA_BUTTON_LABEL_MAX).toBe(20);
    expect(WA_BUTTON_ID_MAX).toBe(256);
    expect(WA_BUTTON_BODY_MAX).toBe(1024);
  });
});

describe("botones de WhatsApp: validación", () => {
  it("acepta de 1 a 3 botones válidos", () => {
    for (const n of [1, 2, 3]) {
      const buttons = Array.from({ length: n }, (_, i) => b(`id_${i}`, `Opción ${i}`));
      expect(whatsappButtonsSchema.safeParse(buttons).success).toBe(true);
    }
  });

  it("rechaza 0 botones y más de 3", () => {
    expect(whatsappButtonsSchema.safeParse([]).success).toBe(false);
    const four = [b("a", "A"), b("b", "B"), b("c", "C"), b("d", "D")];
    expect(whatsappButtonsSchema.safeParse(four).success).toBe(false);
  });

  it("rechaza etiqueta vacía, de solo espacios o de más de 20 caracteres", () => {
    expect(whatsappButtonsSchema.safeParse([b("a", "")]).success).toBe(false);
    expect(whatsappButtonsSchema.safeParse([b("a", "   ")]).success).toBe(false);
    expect(whatsappButtonsSchema.safeParse([b("a", "x".repeat(21))]).success).toBe(false);
    expect(whatsappButtonsSchema.safeParse([b("a", "x".repeat(20))]).success).toBe(true);
  });

  it("rechaza id vacío o de más de 256 caracteres", () => {
    expect(whatsappButtonsSchema.safeParse([b("", "Sí")]).success).toBe(false);
    expect(whatsappButtonsSchema.safeParse([b("  ", "Sí")]).success).toBe(false);
    expect(whatsappButtonsSchema.safeParse([b("i".repeat(257), "Sí")]).success).toBe(false);
    expect(whatsappButtonsSchema.safeParse([b("i".repeat(256), "Sí")]).success).toBe(true);
  });

  it("rechaza ids duplicados y marca el segundo", () => {
    const r = whatsappButtonsSchema.safeParse([b("si", "Sí"), b("si", "No")]);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.path).toEqual([1, "id"]);
  });

  it("rechaza etiquetas repetidas sin distinguir mayúsculas", () => {
    expect(whatsappButtonsSchema.safeParse([b("a", "Sí"), b("b", "sí")]).success).toBe(false);
  });

  it("rechaza un cuerpo vacío o de más de 1024 caracteres", () => {
    expect(checkButtonMessage({ body: "", buttons: [b("a", "Sí")] }).ok).toBe(false);
    expect(checkButtonMessage({ body: "x".repeat(1025), buttons: [b("a", "Sí")] }).ok).toBe(false);
    expect(checkButtonMessage({ body: "x".repeat(1024), buttons: [b("a", "Sí")] }).ok).toBe(true);
  });

  it("devuelve un motivo en español", () => {
    const r = checkButtonMessage({ body: "Hola", buttons: [] });
    expect(r).toEqual({ ok: false, error: "Agrega al menos un botón" });
  });
});

describe("botones de WhatsApp: payload", () => {
  it("arma la estructura exacta de la Cloud API", () => {
    expect(
      buildButtonsPayload({
        body: "¿Confirmas tu cita?",
        buttons: [b("confirm", "Confirmo"), b("resched", "Reagendar"), b("no", "No puedo")],
      })
    ).toEqual({
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: "¿Confirmas tu cita?" },
        action: {
          buttons: [
            { type: "reply", reply: { id: "confirm", title: "Confirmo" } },
            { type: "reply", reply: { id: "resched", title: "Reagendar" } },
            { type: "reply", reply: { id: "no", title: "No puedo" } },
          ],
        },
      },
    });
  });

  it("recorta espacios y conserva el orden", () => {
    const p = buildButtonsPayload({ body: "  Hola  ", buttons: [b(" a ", " Uno "), b("b", "Dos")] });
    expect(p.interactive.body.text).toBe("Hola");
    expect(p.interactive.action.buttons.map((x) => x.reply)).toEqual([
      { id: "a", title: "Uno" },
      { id: "b", title: "Dos" },
    ]);
  });

  it("lanza si el mensaje no cumple los límites", () => {
    expect(() => buildButtonsPayload({ body: "Hola", buttons: [] })).toThrow();
    expect(() => buildButtonsPayload({ body: "x".repeat(1025), buttons: [b("a", "Sí")] })).toThrow();
    expect(() => buildButtonsPayload({ body: "Hola", buttons: [b("a", "Sí"), b("a", "No")] })).toThrow();
  });
});
