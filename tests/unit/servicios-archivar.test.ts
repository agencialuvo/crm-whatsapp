import { describe, expect, it } from "vitest";
import { byCatalogStatus, countByCatalogStatus } from "@/lib/salon/catalog-status";
import { ARCHIVED_SERVICE_LABEL, serviceDisplayName } from "@/lib/salon/service-label";

/** 0104 — Servicios archivados: la etiqueta del historial y el filtro «Activos / Desactivados». */

describe("serviceDisplayName", () => {
  it("un servicio vivo conserva su nombre; uno archivado se muestra como «Servicio sin nombre»", () => {
    expect(serviceDisplayName({ name: "Corte", deletedAt: null })).toBe("Corte");
    expect(serviceDisplayName({ name: "Corte", deletedAt: new Date() })).toBe(ARCHIVED_SERVICE_LABEL);
    expect(serviceDisplayName({ name: "Corte", deletedAt: "2026-12-01T00:00:00Z" })).toBe("Servicio sin nombre");
  });

  it("sin servicio (la venta es de una oferta) no inventa nombre", () => {
    expect(serviceDisplayName(null)).toBeNull();
    expect(serviceDisplayName({ name: null, deletedAt: null })).toBeNull();
  });
});

describe("filtro Activos / Desactivados", () => {
  const list = [
    { id: "a", active: true },
    { id: "b", active: false },
    { id: "c", active: true },
  ];

  it("por defecto (activos) esconde los desactivados; «desactivados» muestra solo esos", () => {
    expect(byCatalogStatus(list, "activos").map((s) => s.id)).toEqual(["a", "c"]);
    expect(byCatalogStatus(list, "desactivados").map((s) => s.id)).toEqual(["b"]);
  });

  it("cuenta cuántos hay de cada estado", () => {
    expect(countByCatalogStatus(list)).toEqual({ activos: 2, desactivados: 1 });
    expect(countByCatalogStatus([])).toEqual({ activos: 0, desactivados: 0 });
  });
});
