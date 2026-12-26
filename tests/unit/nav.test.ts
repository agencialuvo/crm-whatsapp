import { describe, expect, it } from "vitest";
import {
  appNavGroups,
  isNavActive,
  NAV_V2,
  salonHomePath,
  SETTINGS_ITEM,
  settingsSections,
  SYSTEM_TITLE,
} from "@/lib/nav";

/**
 * #87 — El menú agrupado y Ajustes en tres secciones. Lo que aparece y lo
 * que no lo deciden las banderas (`AGENDA`, `CHANNELS`, `ATRIBUCION`) y el
 * rol; aquí se afirma sobre el modelo, sin dibujar nada.
 */

const labels = (groups: { items: { label: string }[] }[]) =>
  groups.map((g) => g.items.map((i) => i.label));

describe("barra lateral agrupada (v1.0)", () => {
  it("con todo apagado y como miembro: Gestión y equipo (Contactos, Medios) y Sistema", () => {
    const groups = appNavGroups({ role: "member" });
    expect(groups.map((g) => g.title)).toEqual(["Gestión y equipo", "Sistema"]);
    expect(labels(groups)).toEqual([["Contactos", "Medios"], ["Notificaciones", "Ajustes"]]);
  });

  it("AGENDA añade Citas en Trabajo", () => {
    const groups = appNavGroups({ agenda: true, role: "member" });
    expect(labels(groups)).toEqual([["Citas"], ["Contactos", "Medios"], ["Notificaciones", "Ajustes"]]);
  });

  it("dueño con SALON: Trabajo, Gestión y equipo, Agente y herramientas y Sistema, en el orden pedido", () => {
    const groups = appNavGroups({ salon: true, agenda: true, role: "owner" });
    expect(groups.map((g) => g.title)).toEqual(["Trabajo", "Gestión y equipo", "Agente y herramientas", "Sistema"]);
    expect(labels(groups)).toEqual([
      ["Panel", "Caja", "Citas", "Clientes"],
      ["Servicios", "Equipo", "Gastos", "Contactos", "Medios"],
      ["Artefactos"],
      ["Notificaciones", "Ajustes"],
    ]);
    expect(groups.map((g) => g.bottom ?? false)).toEqual([false, false, false, true]);
  });

  it("la v1.0 oculta Bandeja, Pipeline y todo el bloque Agente; las rutas siguen existiendo", () => {
    expect(NAV_V2).toBe(false);
    for (const role of ["owner", "admin", "member", null]) {
      const hrefs = appNavGroups({ salon: true, agenda: true, role }).flatMap((g) =>
        g.items.map((i) => i.href)
      );
      for (const h of ["/bandeja", "/pipeline", "/guia-de-inicio", "/agente", "/laboratorio", "/resultados"]) {
        expect(hrefs, `${role} ${h}`).not.toContain(h);
      }
    }
  });

  it("Ajustes vive en el grupo Sistema, al pie, y cada entrada trae icono", () => {
    const groups = appNavGroups({ salon: true, agenda: true, role: "owner" });
    const sistema = groups.find((g) => g.bottom)!;
    expect(sistema.title).toBe(SYSTEM_TITLE);
    expect(sistema.items).toContain(SETTINGS_ITEM);
    expect(SETTINGS_ITEM.href).toBe("/ajustes");
    expect(SYSTEM_TITLE).toBe("Sistema");
    for (const item of groups.flatMap((g) => g.items)) expect(item.icon).toBeDefined();
  });

  it("una ruta hija activa su entrada, y /ajustes no activa nada más", () => {
    expect(isNavActive("/bandeja/cv_123", "/bandeja")).toBe(true);
    expect(isNavActive("/bandeja", "/bandeja")).toBe(true);
    expect(isNavActive("/inboxes", "/bandeja")).toBe(false);
    expect(isNavActive("/ajustes/ia", "/ajustes")).toBe(true);
    expect(isNavActive("/ajustes/ia", "/agente")).toBe(false);
  });
});

describe("entrada con SALON encendido", () => {
  it("dueño y administrador entran al Panel, que es una entrada visible del menú", () => {
    for (const role of ["owner", "admin"]) {
      const home = salonHomePath({ agenda: true, role });
      expect(home).toBe("/panel");
      const hrefs = appNavGroups({ salon: true, agenda: true, role }).flatMap((g) =>
        g.items.map((i) => i.href)
      );
      expect(hrefs).toContain(home);
      expect(isNavActive("/panel", home)).toBe(true);
    }
  });

  it("un miembro del equipo, sin Panel, entra a Citas o a Contactos (siempre en su menú)", () => {
    for (const agenda of [true, false]) {
      const home = salonHomePath({ agenda, role: "member" });
      expect(home).toBe(agenda ? "/citas" : "/contactos");
      const hrefs = appNavGroups({ salon: true, agenda, role: "member" }).flatMap((g) =>
        g.items.map((i) => i.href)
      );
      expect(hrefs).toContain(home);
    }
  });
});

describe("ajustes por secciones", () => {
  const links = (s: { title: string; links: { label: string }[] }[]) =>
    Object.fromEntries(s.map((x) => [x.title, x.links.map((l) => l.label)]));

  it("con todo apagado: Canales, Negocio, Sistema (IA) y Cuenta con lo mínimo", () => {
    const sections = settingsSections({});
    expect(sections.map((s) => s.title)).toEqual(["Canales", "Negocio", "Sistema", "Cuenta"]);
    expect(links(sections)).toEqual({
      Canales: ["WhatsApp"],
      Negocio: ["Perfil", "Plantillas", "Equipo"],
      Sistema: ["IA"],
      Cuenta: ["Mi perfil", "Seguridad", "Cambiar contraseña"],
    });
  });

  it("cada bandera añade su enlace en su sección y en ninguna otra", () => {
    // 023: con un canal social, "Estado" abre la sección.
    expect(links(settingsSections({ messenger: true }))).toEqual({
      Canales: ["Estado", "WhatsApp", "Messenger"],
      Negocio: ["Perfil", "Plantillas", "Equipo"],
      Sistema: ["IA"],
      Cuenta: ["Mi perfil", "Seguridad", "Cambiar contraseña"],
    });
    expect(links(settingsSections({ instagram: true })).Canales).toEqual([
      "Estado",
      "WhatsApp",
      "Instagram",
    ]);
    expect(
      links(settingsSections({ instagram: true, messenger: true, tiktok: true })).Canales
    ).toEqual(["Estado", "WhatsApp", "Instagram", "Messenger", "TikTok"]);
    expect(links(settingsSections({ agenda: true }))).toEqual({
      Canales: ["WhatsApp"],
      Negocio: ["Perfil", "Plantillas", "Equipo", "Agenda"],
      Sistema: ["IA"],
      Cuenta: ["Mi perfil", "Seguridad", "Cambiar contraseña"],
    });
    expect(links(settingsSections({ atribucion: true }))).toEqual({
      Canales: ["WhatsApp"],
      Negocio: ["Perfil", "Plantillas", "Equipo", "Anuncios"],
      Sistema: ["IA"],
      Cuenta: ["Mi perfil", "Seguridad", "Cambiar contraseña"],
    });
  });

  it("Fidelización existe solo con SALON, entre Negocio y Sistema, con campaña de cumpleaños y tarjeta", () => {
    expect(settingsSections({}).map((s) => s.title)).not.toContain("Fidelización");
    const sections = settingsSections({ salon: true });
    expect(sections.map((s) => s.title)).toEqual(["Canales", "Negocio", "Fidelización", "Sistema", "Cuenta"]);
    expect(links(sections).Fidelización).toEqual(["Campaña de cumpleaños", "Tarjeta de sellos"]);
    expect(links(sections).Negocio).toEqual(["Perfil", "Plantillas", "Equipo"]);
  });

  it("«IA» sale del menú cuando el consumo lo gestionan las Monedas, y no deja secciones vacías", () => {
    const sections = settingsSections({ ia: false });
    expect(sections.map((s) => s.title)).toEqual(["Canales", "Negocio", "Cuenta"]);
    expect(sections.flatMap((s) => s.links).some((l) => l.href === "/ajustes/ia")).toBe(false);
    const con = settingsSections({ ia: false, menu: true, suscripcion: true, monedas: true });
    expect(links(con).Sistema).toEqual(["Menú", "Suscripción", "Monedas"]);
  });

  it("Agenda vive en Negocio, justo después de Equipo, y ya no existe la sección Agente", () => {
    const sections = settingsSections({ agenda: true });
    expect(sections.map((s) => s.title)).not.toContain("Agente");
    expect(links(sections).Negocio!.slice(2, 4)).toEqual(["Equipo", "Agenda"]);
  });

  it("con todo encendido, cada pantalla de Ajustes tiene exactamente un enlace", () => {
    const all = settingsSections({
      agenda: true,
      atribucion: true,
      instagram: true,
      messenger: true,
      tiktok: true,
    })
      .flatMap((s) => s.links)
      .map((l) => l.href);
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(
      [
        "/ajustes/canales",
        "/ajustes/whatsapp",
        "/ajustes/instagram",
        "/ajustes/messenger",
        "/ajustes/tiktok",
        "/ajustes/ia",
        "/ajustes/calendario",
        "/ajustes/negocio/perfil",
        "/ajustes/plantillas",
        "/ajustes/equipo",
        "/ajustes/anuncios",
        "/ajustes/perfil#perfil",
        "/ajustes/perfil#seguridad",
        "/ajustes/perfil#cambiar-contrasena",
      ].sort()
    );
  });

  it("el Laboratorio no está en Ajustes (ni en el menú de la v1.0)", () => {
    const hrefs = settingsSections({ agenda: true, atribucion: true, messenger: true })
      .flatMap((s) => s.links)
      .map((l) => l.href);
    expect(hrefs).not.toContain("/laboratorio");
  });
});
