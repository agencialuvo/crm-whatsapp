import { describe, expect, it } from "vitest";
import { interactiveView } from "@/lib/whatsapp-buttons-ui";
import { mediaLabel } from "@/components/inbox/helpers";

/** Paso 6: lo que la burbuja del hilo muestra de un mensaje con botones, y que lo demás no cambie. */

describe("interactiveView", () => {
  it("devuelve el cuerpo y los rótulos de los botones enviados", () => {
    expect(
      interactiveView({
        body: "¿Vienes mañana?",
        buttons: [
          { id: "confirmed", label: "Confirmar" },
          { id: "reschedule", label: "Reagendar" },
        ],
      })
    ).toEqual({ body: "¿Vienes mañana?", labels: ["Confirmar", "Reagendar"] });
  });

  it("sin cuerpo en el payload usa el texto del mensaje", () => {
    expect(interactiveView({ buttons: [{ id: "a", label: "A" }] }, "Texto del mensaje")).toEqual({
      body: "Texto del mensaje",
      labels: ["A"],
    });
    expect(interactiveView({ body: "   ", buttons: [] }, "Respaldo").body).toBe("Respaldo");
  });

  it.each([null, undefined, "x", 3, [], { buttons: "no" }, { buttons: [null, 1, {}] }])(
    "un payload dañado (%j) no revienta y no inventa botones",
    (payload) => {
      const v = interactiveView(payload, null);
      expect(v.body).toBe("");
      expect(v.labels).toEqual([]);
    }
  );

  it("nunca muestra más de 3 botones ni rótulos vacíos", () => {
    const buttons = ["A", "B", " ", "D", "E"].map((label, i) => ({ id: `i${i}`, label }));
    expect(interactiveView({ body: "x", buttons }).labels).toEqual(["A", "B"]);
  });
});

describe("mediaLabel", () => {
  it("nombra el mensaje con botones sin tocar los demás", () => {
    expect(mediaLabel("interactive")).toBe("Mensaje con botones");
    expect(mediaLabel("image")).toBe("Imagen");
    expect(mediaLabel("location")).toBe("Ubicación");
    expect(mediaLabel("contacts")).toBe("Contacto compartido");
    expect(mediaLabel("template")).toBe("Plantilla");
    expect(mediaLabel("desconocido")).toBe("Contenido");
  });
});
