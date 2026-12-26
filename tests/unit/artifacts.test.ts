import { describe, expect, it } from "vitest";
import {
  ARTIFACT_FILTERS,
  ARTIFACT_KINDS,
  ARTIFACT_STATUS_FILTERS,
  ARTIFACT_TYPE_FILTERS,
  CREATE_EVENT_HREF,
  filterArtifacts,
  matchesArtifactFilters,
} from "@/lib/artifacts";
import { NAV_ITEM_CATALOG, appNavGroups } from "@/lib/nav";
import { NAV_ITEM_GROUP } from "@/lib/nav-keys";
import { ICON_KEYS } from "@/lib/icon-catalog";

const ev = (id: string, status: "active" | "paused") => ({ id, status });

describe("Artefactos — listado", () => {
  const items = [ev("a", "active"), ev("b", "paused"), ev("c", "active")];

  it("Todos y Calendarios muestran todo (hoy todo artefacto es un calendario)", () => {
    expect(filterArtifacts(items, "all").map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(filterArtifacts(items, "calendars").map((i) => i.id)).toEqual(["a", "b", "c"]);
  });

  it("Activos y En pausa filtran por estado y no alteran el original", () => {
    expect(filterArtifacts(items, "active").map((i) => i.id)).toEqual(["a", "c"]);
    expect(filterArtifacts(items, "paused").map((i) => i.id)).toEqual(["b"]);
    expect(items).toHaveLength(3);
  });

  it("Formulario y Landing están declarados pero solo el evento tiene filtro y backend", () => {
    expect(Object.keys(ARTIFACT_KINDS)).toEqual(["event", "page", "form", "landing"]);
    expect(ARTIFACT_FILTERS.map((f) => f.id)).toEqual(["all", "calendars", "active", "paused"]);
  });

  it("filtros por tipo y por estado se combinan; Formularios y Landing quedan «próximamente»", () => {
    expect(ARTIFACT_TYPE_FILTERS.map((f) => [f.id, f.soon])).toEqual([
      ["all", false],
      ["event", false],
      ["page", false],
      ["form", true],
      ["landing", true],
    ]);
    expect(ARTIFACT_STATUS_FILTERS.map((f) => f.id)).toEqual(["all", "active", "paused"]);
    expect(matchesArtifactFilters("event", "active", "all", "all")).toBe(true);
    expect(matchesArtifactFilters("event", "active", "page", "all")).toBe(false);
    expect(matchesArtifactFilters("page", "paused", "page", "paused")).toBe(true);
    expect(matchesArtifactFilters("page", "paused", "all", "active")).toBe(false);
    expect(matchesArtifactFilters("event", "paused", "event", "paused")).toBe(true);
  });

  it("el acceso directo desde Citas abre un evento nuevo en Artefactos", () => {
    expect(CREATE_EVENT_HREF).toBe("/artefactos?nuevo=evento");
  });
});

describe("Artefactos — menú lateral", () => {
  const hrefs = (role: string | null, agenda: boolean) =>
    appNavGroups({ agenda, salon: true, role, automations: false }).flatMap((g) => g.items.map((i) => i.href));

  it("existe en el catálogo, en «Agente y herramientas», con icono válido y el módulo de la agenda", () => {
    const e = NAV_ITEM_CATALOG.artefactos;
    expect(e.href).toBe("/artefactos");
    expect(e.module).toBe("agenda");
    expect(NAV_ITEM_GROUP.artefactos).toBe("agente");
    expect(ICON_KEYS).toContain(e.iconKey);
  });

  it("lo ve quien administra, en «Agente y herramientas», y solo con la agenda de la instancia", () => {
    const owner = hrefs("owner", true);
    expect(owner).toContain("/artefactos");
    expect(owner.indexOf("/artefactos")).toBeGreaterThan(owner.indexOf("/medios"));
    expect(hrefs("admin", true)).toContain("/artefactos");
    expect(hrefs("owner", false)).not.toContain("/artefactos");
  });

  it("un miembro del equipo no lo ve", () => {
    expect(hrefs("member", true)).not.toContain("/artefactos");
  });
});
