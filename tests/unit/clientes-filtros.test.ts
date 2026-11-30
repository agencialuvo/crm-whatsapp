import { describe, expect, it } from "vitest";
import { clientFiltersActive, filterClients, NO_CLIENT_FILTERS } from "@/lib/salon/clients-filter";

/** Clientes → «Filtros»: visitas y cumpleaños sobre la lista ya cargada («este mes» = mes del negocio). */
const c = (name: string, visits: number, birthdayMonth: number | null) => ({
  name,
  visits,
  birthdayDay: birthdayMonth ? 10 : null,
  birthdayMonth,
});
const list = [c("Ana", 1, 11), c("Beto", 3, 5), c("Caro", 0, null), c("Dani", 2, 11)];
const names = (xs: { name: string }[]) => xs.map((x) => x.name);
const today = "2026-11-29";

describe("filterClients", () => {
  it("sin filtros devuelve la misma lista", () => {
    expect(clientFiltersActive(NO_CLIENT_FILTERS)).toBe(false);
    expect(filterClients(list, NO_CLIENT_FILTERS, today)).toBe(list);
  });

  it("visitas del periodo: una y recurrentes (2+)", () => {
    expect(names(filterClients(list, { visits: "nuevos", birthday: "todos" }, today))).toEqual(["Ana"]);
    expect(names(filterClients(list, { visits: "recurrentes", birthday: "todos" }, today))).toEqual(["Beto", "Dani"]);
  });

  it("cumpleaños: este mes (del negocio), con y sin registrar", () => {
    expect(names(filterClients(list, { visits: "todas", birthday: "este_mes" }, today))).toEqual(["Ana", "Dani"]);
    expect(names(filterClients(list, { visits: "todas", birthday: "registrado" }, today))).toEqual(["Ana", "Beto", "Dani"]);
    expect(names(filterClients(list, { visits: "todas", birthday: "sin_registrar" }, today))).toEqual(["Caro"]);
  });

  it("los filtros se combinan", () => {
    expect(names(filterClients(list, { visits: "recurrentes", birthday: "este_mes" }, today))).toEqual(["Dani"]);
  });
});
