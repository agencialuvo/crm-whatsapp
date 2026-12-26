import { describe, expect, it } from "vitest";
import {
  EMPTY_PROFILE,
  attendsInPerson,
  attendsOnline,
  normalizeProfile,
  overrideOrNull,
  profileDefaults,
  profileIssue,
  profilePutSchema,
} from "@/lib/business-profile";
import { DAYS_OFF_MAX_RANGE, daysInRange, daysOffPostSchema, groupDaysOff } from "@/lib/agenda/days-off";

describe("perfil del negocio", () => {
  it("sin nada guardado devuelve el perfil vacío, sin lanzar", () => {
    expect(normalizeProfile(undefined)).toEqual(EMPTY_PROFILE);
    expect(normalizeProfile("basura")).toEqual(EMPTY_PROFILE);
    expect(normalizeProfile(null)).toEqual(EMPTY_PROFILE);
  });

  it("recorta, descarta valores rotos y conserva lo válido", () => {
    const p = normalizeProfile({
      description: "  Hola  ",
      modality: "volando",
      mapUrl: "javascript:alert(1)",
      email: "no-es-correo",
      phone: "+51 999",
      socials: { instagram: "instagram.com/mi", tiktok: "no es url", evil: "https://x.com" },
    });
    expect(p.description).toBe("Hola");
    expect(p.modality).toBe("ambas");
    expect(p.mapUrl).toBe("");
    expect(p.email).toBe("");
    expect(p.phone).toBe("+51 999");
    expect(p.socials).toEqual({ instagram: "https://instagram.com/mi" });
  });

  it("el PUT es estricto y valida correo, mapa y redes; vacío siempre vale", () => {
    expect(profilePutSchema.safeParse({ foo: 1 }).success).toBe(false);
    expect(profilePutSchema.safeParse({ modality: "otra" }).success).toBe(false);
    expect(profileIssue({ email: "", mapUrl: "", socials: { instagram: "" } })).toBeNull();
    expect(profileIssue({ email: "mal" })?.field).toBe("email");
    expect(profileIssue({ mapUrl: "ftp://x" })?.field).toBe("mapUrl");
    expect(profileIssue({ socials: { tiktok: "nada" } })?.field).toBe("socials.tiktok");
    expect(profileIssue({ socials: { otra: "https://a.com" } })?.field).toBe("socials");
  });

  it("celular único: migra el WhatsApp de antes y exige código de país con la casilla", () => {
    const legacy = normalizeProfile({ phone: "123456", whatsapp: "+51 999 888 777" });
    expect(legacy.phone).toBe("+51 999 888 777");
    expect(legacy.hasWhatsapp).toBe(true);
    const nuevo = normalizeProfile({ phone: "+51 999 888 777", hasWhatsapp: true, whatsappMessage: " Hola " });
    expect(nuevo.whatsappMessage).toBe("Hola");
    expect(normalizeProfile({ phone: "999", hasWhatsapp: false, whatsappMessage: "x" }).whatsappMessage).toBe("");
    expect(profileIssue({ phone: "12", hasWhatsapp: true })?.field).toBe("phone");
    expect(profileIssue({ phone: "+51 999 888 777", hasWhatsapp: true })).toBeNull();
    expect(profileIssue({ socials: { telegram: "t.me/mi", x: "x.com/mi", linkedin: "linkedin.com/in/mi" } })).toBeNull();
  });

  it("la modalidad decide qué aplica", () => {
    expect(attendsInPerson("presencial")).toBe(true);
    expect(attendsInPerson("virtual")).toBe(false);
    expect(attendsOnline("presencial")).toBe(false);
    expect(attendsOnline("ambas")).toBe(true);
  });
});

describe("días libres", () => {
  it("valida el rango y su tope", () => {
    expect(daysInRange("2026-12-24", undefined)).toEqual({ ok: true, days: ["2026-12-24"] });
    expect(daysInRange("2026-12-24", "2026-12-26")).toEqual({ ok: true, days: ["2026-12-24", "2026-12-25", "2026-12-26"] });
    expect(daysInRange("2026-12-26", "2026-12-24").ok).toBe(false);
    expect(daysInRange("2026-02-31", undefined).ok).toBe(false);
    expect(daysInRange("2026-01-01", "2026-12-31").ok).toBe(false);
    const max = daysInRange("2026-01-01", "2026-03-01");
    expect(max.ok).toBe(true);
    if (max.ok) expect(max.days.length).toBeLessThanOrEqual(DAYS_OFF_MAX_RANGE);
  });

  it("el alta es estricta", () => {
    expect(daysOffPostSchema.safeParse({ from: "2026-12-25" }).success).toBe(true);
    expect(daysOffPostSchema.safeParse({ from: "25/12/2026" }).success).toBe(false);
    expect(daysOffPostSchema.safeParse({ from: "2026-12-25", extra: 1 }).success).toBe(false);
  });

  it("junta días seguidos con el mismo alcance y motivo, y separa lo demás", () => {
    const rows = [
      { id: "a", day: "2026-12-24", staffId: null, notes: "Navidad" },
      { id: "b", day: "2026-12-25", staffId: null, notes: "Navidad" },
      { id: "c", day: "2026-12-26", staffId: null, notes: "Otro" },
      { id: "d", day: "2026-12-25", staffId: "stf_1", notes: "Navidad" },
      { id: "e", day: "2026-12-31", staffId: null, notes: "Navidad" },
    ];
    const g = groupDaysOff(rows);
    expect(g.map((r) => [r.from, r.to, r.staffId, r.ids])).toEqual([
      ["2026-12-24", "2026-12-25", null, ["a", "b"]],
      ["2026-12-25", "2026-12-25", "stf_1", ["d"]],
      ["2026-12-26", "2026-12-26", null, ["c"]],
      ["2026-12-31", "2026-12-31", null, ["e"]],
    ]);
  });
});

describe("Artefactos — prellenado desde el Perfil", () => {
  const profile = normalizeProfile({
    description: "Somos un salón",
    modality: "ambas",
    address: "Av. Principal 123",
    reference: "Frente al parque",
    mapUrl: "https://maps.app.goo.gl/x",
    phone: "+51 999 888 777",
    hasWhatsapp: true,
    email: "hola@x.com",
    socials: { instagram: "instagram.com/mi" },
  });

  it("los valores por defecto siguen la misma regla que la página pública", () => {
    const d = profileDefaults(profile);
    expect(d.address).toBe("Av. Principal 123. Frente al parque");
    expect(d.whatsapp).toBe("+51 999 888 777");
    expect(d.socials).toEqual({ instagram: "https://instagram.com/mi" });
    const virtual = profileDefaults({ ...profile, modality: "virtual", hasWhatsapp: false });
    expect(virtual.address).toBe("");
    expect(virtual.mapUrl).toBe("");
    expect(virtual.whatsapp).toBe("");
  });

  it("lo que no se toca se guarda vacío (sigue al Perfil); lo editado se guarda tal cual", () => {
    expect(overrideOrNull("+51 999 888 777", "+51 999 888 777")).toBeNull();
    expect(overrideOrNull("  +51 999 888 777 ", "+51 999 888 777")).toBeNull();
    expect(overrideOrNull("+51 111 222 333", "+51 999 888 777")).toBe("+51 111 222 333");
    expect(overrideOrNull("", "+51 999 888 777")).toBeNull();
    expect(overrideOrNull("hola", "")).toBe("hola");
  });
});
