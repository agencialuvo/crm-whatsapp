import { describe, expect, it } from "vitest";
import { parseMeetingLink, quitarLineasDeEnlace } from "@/lib/meeting-link";

describe("parseMeetingLink", () => {
  it("acepta direcciones web de reunión", () => {
    expect(parseMeetingLink("https://meet.google.com/abc-defg-hij")).toBe("https://meet.google.com/abc-defg-hij");
    expect(parseMeetingLink("  https://us02web.zoom.us/j/123?pwd=x  ")).toBe("https://us02web.zoom.us/j/123?pwd=x");
    expect(parseMeetingLink("http://sala.miempresa.com/entrar")).toBe("http://sala.miempresa.com/entrar");
  });

  it("rechaza correos, teléfonos y texto suelto", () => {
    for (const malo of ["ana@correo.com", "mailto:ana@correo.com", "+51 999 888 777", "mi sala de zoom", "meet.google.com/abc", "", "   ", null, undefined]) {
      expect(parseMeetingLink(malo as string | null | undefined)).toBeNull();
    }
  });

  it("rechaza esquemas que no son web, credenciales, hosts locales y espacios", () => {
    for (const malo of ["javascript:alert(1)", "ftp://x.com/a", "https://user:pw@zoom.us/j/1", "https://ana@zoom.us/j/1", "https://localhost/sala", "https://sala/entrar", "https://miequipo.local/x", "https://zoom.us/j/1 y más"]) {
      expect(parseMeetingLink(malo)).toBeNull();
    }
  });
});

describe("quitarLineasDeEnlace", () => {
  it("quita las líneas «Enlace:» que escribió el modelo y deja el resto", () => {
    expect(quitarLineasDeEnlace("¡Listo! Te agendé.\nEnlace: ana@correo.com")).toBe("¡Listo! Te agendé.");
    expect(quitarLineasDeEnlace("Listo\n🔗 Enlace de la reunión: https://x.com\nTe esperamos")).toBe("Listo\nTe esperamos");
  });

  it("no toca textos que solo mencionan la palabra", () => {
    expect(quitarLineasDeEnlace("Te mando el enlace en un momento")).toBe("Te mando el enlace en un momento");
  });

  it("si todo era la línea, queda vacío (el llamador pone su texto por defecto)", () => {
    expect(quitarLineasDeEnlace("Enlace: https://x.com")).toBe("");
  });
});
