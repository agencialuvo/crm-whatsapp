import { describe, expect, it } from "vitest";
import {
  DEFAULT_CYCLE_OPTIONS,
  cleanHistory,
  collapseVisits,
  foldVisitDays,
  resolveCycle,
  robustMedian,
} from "@/lib/salon/visits";
import { computeRepurchase, type CycleClientInput } from "@/lib/salon/insights";

/** Paso 1 del rediseño del Ciclo de recompra: visita unificada, limpieza de intervalos, mediana robusta y ciclo escalonado. */

const reg = (...days: string[]) => days.map((day) => ({ day, promo: false }));
const addDays = (start: string, n: number) => new Date(Date.parse(`${start}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const every = (start: string, step: number, count: number) => Array.from({ length: count }, (_, i) => addDays(start, i * step));

describe("visita unificada por día", () => {
  it("varios eventos el mismo día son una visita; el orden de entrada no importa", () => {
    const v = foldVisitDays([...reg("2026-01-11", "2026-01-01", "2026-01-01")]);
    expect(v).toEqual([
      { day: "2026-01-01", promo: false },
      { day: "2026-01-11", promo: false },
    ]);
  });

  it("el día es promocional solo si TODOS sus eventos lo fueron", () => {
    expect(foldVisitDays([{ day: "2026-01-01", promo: true }])[0]!.promo).toBe(true);
    expect(foldVisitDays([{ day: "2026-01-01", promo: true }, { day: "2026-01-01", promo: false }])[0]!.promo).toBe(false);
  });
});

describe("visitas pegadas (retoques y correcciones)", () => {
  it("el umbral es «≤ 3 días»: a 3 se junta, a 4 ya es otra visita", () => {
    expect(collapseVisits(foldVisitDays(reg("2026-01-01", "2026-01-04")), 3).visits).toHaveLength(1);
    expect(collapseVisits(foldVisitDays(reg("2026-01-01", "2026-01-05")), 3).visits).toHaveLength(2);
  });

  it("un retoque a los 2 días no crea un intervalo de 2 ni acorta el siguiente: A(0), B(2), C(30) → [30]", () => {
    const h = cleanHistory(reg("2026-01-01", "2026-01-03", "2026-01-31"));
    expect(h.gaps).toEqual([30]);
    expect(h.absorbed).toBe(1);
    expect(h.visits).toBe(2);
    expect(h.lastDay).toBe("2026-01-31");
  });

  it("el ancla es la primera visita del grupo (no se encadena sin fin)", () => {
    const h = cleanHistory(reg("2026-01-01", "2026-01-04", "2026-01-07"));
    expect(h.visits).toBe(2);
    expect(h.gaps).toEqual([6]);
  });

  it("el umbral es configurable", () => {
    expect(cleanHistory(reg("2026-01-01", "2026-01-08"), { minIntervalDays: 7 }).visits).toBe(1);
    expect(cleanHistory(reg("2026-01-01", "2026-01-08"), { minIntervalDays: 0 }).gaps).toEqual([7]);
  });
});

describe("visitas promocionales (cumpleaños)", () => {
  const events = [...reg("2026-01-01", "2026-01-11", "2026-01-21"), { day: "2026-01-26", promo: true }, ...reg("2026-02-10")];

  it("los intervalos que tocan la visita con descuento no cuentan", () => {
    const h = cleanHistory(events);
    expect(h.gaps).toEqual([10, 10]); // sin la regla serían [10, 10, 5, 15]
    expect(h.promoVisits).toBe(1);
  });

  it("pero SÍ cuenta como visita para «cuántos días sin venir»", () => {
    const h = cleanHistory([...reg("2026-01-01", "2026-01-11"), { day: "2026-03-01", promo: true }]);
    expect(h.lastDay).toBe("2026-03-01");
    expect(h.gaps).toEqual([10]);
  });

  it("si ese día también hubo una atención normal, el día cuenta como normal", () => {
    const h = cleanHistory([{ day: "2026-01-01", promo: false }, { day: "2026-01-11", promo: true }, { day: "2026-01-11", promo: false }]);
    expect(h.gaps).toEqual([10]);
  });
});

describe("mediana robusta", () => {
  it("sin datos no hay ciclo", () => {
    expect(robustMedian([])).toEqual({ days: null, used: 0, discarded: 0 });
  });

  it("con pocas muestras es la mediana simple", () => {
    expect(robustMedian([10, 12, 400])).toEqual({ days: 12, used: 3, discarded: 0 });
  });

  it("descarta los extremos (MAD) y mide con el resto", () => {
    const r = robustMedian([28, 30, 30, 31, 32, 29, 400]);
    expect(r.discarded).toBe(1);
    expect(r.days).toBe(30);
  });

  it("con más de la mitad iguales (MAD = 0) no descarta nada y no se rompe", () => {
    expect(robustMedian([14, 14, 14, 14, 90])).toEqual({ days: 14, used: 5, discarded: 0 });
  });
});

describe("ciclo escalonado: propio → grupo → global", () => {
  const own = [30, 31, 29];
  const group = [20, 21, 19, 20, 22];
  const global = [10, 10, 11, 9, 10, 10];

  it("usa el propio con 3 intervalos limpios", () => {
    expect(resolveCycle({ own, group, global })).toMatchObject({ level: "own", days: 30, intervals: 3 });
  });

  it("sin historial propio suficiente cae al grupo y luego al global", () => {
    expect(resolveCycle({ own: [30, 31], group, global })).toMatchObject({ level: "group", days: 20 });
    expect(resolveCycle({ own: [30], group: [20], global })).toMatchObject({ level: "global", days: 10 });
  });

  it("sin datos suficientes en ningún nivel no avisa; nunca baja de 1 día", () => {
    expect(resolveCycle({ own: [5], group: [], global: [10, 10] })).toBeNull();
    expect(resolveCycle({ global: [0, 0, 0, 0, 0] })?.days).toBe(1);
  });

  it("los umbrales viven en las opciones", () => {
    expect(DEFAULT_CYCLE_OPTIONS.minIntervalDays).toBe(3);
    expect(resolveCycle({ own: [30, 31], global }, { ownMinIntervals: 2 })).toMatchObject({ level: "own" });
  });
});

describe("Ciclo de recompra con la limpieza", () => {
  const client = (id: string, days: string[], promoDays: string[] = []): CycleClientInput => ({ id, name: id, phone: null, days, promoDays });

  it("a cada cliente se le mide con SU ciclo cuando tiene historial: el lento no es «perdido» por el ciclo del negocio", () => {
    const regulars = ["a", "b", "c"].map((id) => client(id, every("2026-03-01", 10, 6))); // 5 intervalos de 10
    const slow = client("slow", ["2026-01-01", "2026-01-31", "2026-03-02", "2026-04-01"]); // 3 intervalos de 30
    const r = computeRepurchase([...regulars, slow], "2026-05-11");
    expect(r.reliable).toBe(true);
    expect(r.medianDays).toBe(10);
    expect(r.reminders.lost).toBe(3); // 21 días con ciclo de 10
    expect(r.reminders.due).toBe(1); // slow: 40 días con SU ciclo de 30 (con el global sería «perdido»)
    expect(r.reminders.list).toHaveLength(1);
    expect(r.reminders.list[0]).toMatchObject({ id: "slow", cycleDays: 30, cycleSource: "own", status: "due", daysSince: 40 });
  });

  it("quien no tiene historial propio suficiente usa el ciclo del negocio y lo dice", () => {
    const base = ["a", "b", "c"].map((id) => client(id, every("2026-03-01", 10, 6)));
    const nuevo = client("nuevo", ["2026-04-01", "2026-04-11"]); // 1 intervalo propio
    const r = computeRepurchase([...base, nuevo], "2026-04-21");
    const n = r.reminders.list.find((x) => x.id === "nuevo");
    expect(n).toMatchObject({ cycleSource: "global", cycleDays: 10, status: "due" });
  });

  it("las visitas con descuento de cumpleaños y las pegadas no entran en la frecuencia, y se informa cuántas", () => {
    const c = client("a", ["2026-01-01", "2026-01-11", "2026-01-13", "2026-01-21", "2026-02-10", "2026-02-20", "2026-03-02"], ["2026-01-26"]);
    const r = computeRepurchase([c], "2026-03-10");
    expect(r.cleaning).toMatchObject({ promoVisits: 1, shortVisits: 1 });
    expect(r.medianDays).toBe(10);
    expect(r.intervals).toBe(4); // los dos que tocan la visita con descuento se descartan
  });

  it("un cliente con muchos intervalos no pesa más que el tope en el ciclo del negocio", () => {
    const heavy = client("heavy", every("2026-01-01", 5, 21)); // 20 intervalos de 5
    const r = computeRepurchase([heavy], "2026-06-01");
    expect(r.intervals).toBe(DEFAULT_CYCLE_OPTIONS.clientGapCap);
  });

  it("dos visitas pegadas son una sola: ese cliente no tiene ciclo", () => {
    const r = computeRepurchase([client("a", ["2026-01-01", "2026-01-03"])], "2026-02-01");
    expect(r).toMatchObject({ clients: 0, intervals: 0, avgDays: null });
    expect(r.cleaning.shortVisits).toBe(1);
  });

  it("sin intervalos suficientes (< 5) no se avisa a nadie", () => {
    const r = computeRepurchase([client("a", every("2026-01-01", 10, 4))], "2026-06-01");
    expect(r.reliable).toBe(false);
    expect(r.reminders.list).toEqual([]);
  });
});

/* ------------------------------ servicio habitual y nivel «group» ------------------------------ */

import { habitualItem, type VisitItem } from "@/lib/salon/visits";

const v = (day: string, item: string | null, itemName: string | null = item): VisitItem => ({ day, item, itemName });

describe("habitualItem (el servicio habitual del cliente)", () => {
  it("gana el que más veces se repite", () => {
    expect(habitualItem([v("2026-01-01", "corte", "Corte"), v("2026-02-01", "tinte", "Tinte"), v("2026-03-01", "corte", "Corte")])).toEqual({
      key: "corte",
      name: "Corte",
    });
  });

  it("en un empate gana el más reciente (sin importar el orden de entrada)", () => {
    const visitas = [v("2026-03-01", "tinte", "Tinte"), v("2026-01-01", "corte", "Corte"), v("2026-02-01", "corte", "Corte"), v("2026-04-01", "tinte", "Tinte")];
    expect(habitualItem(visitas)).toEqual({ key: "tinte", name: "Tinte" });
    expect(habitualItem([...visitas].reverse())).toEqual({ key: "tinte", name: "Tinte" });
  });

  it("«Otro» y lo que no se sabe (item null) no cuentan: no describen un servicio habitual", () => {
    expect(habitualItem([v("2026-01-01", null, null), v("2026-02-01", null, "Otro"), v("2026-03-01", "corte", "Corte")])).toEqual({
      key: "corte",
      name: "Corte",
    });
    // Muchas visitas «Otro» no le ganan a un solo servicio real.
    expect(habitualItem([...Array.from({ length: 6 }, (_, i) => v(`2026-0${i + 1}-01`, null, "Otro")), v("2026-07-01", "corte", "Corte")])?.key).toBe("corte");
  });

  it("sin ningún servicio conocido (o sin visitas) devuelve null", () => {
    expect(habitualItem([])).toBeNull();
    expect(habitualItem([v("2026-01-01", null, null), v("2026-02-01", null, "Otro")])).toBeNull();
  });

  it("toma el nombre más reciente del servicio (si lo renombraron)", () => {
    expect(habitualItem([v("2026-01-01", "corte", "Corte"), v("2026-02-01", "corte", "Corte clásico")])).toEqual({ key: "corte", name: "Corte clásico" });
  });
});

describe("computeRepurchase — nivel «group»", () => {
  const ASOF = "2026-06-30";
  const cli = (id: string, days: string[], group: CycleClientInput["group"]): CycleClientInput => ({
    id,
    name: `Cliente ${id}`,
    phone: null,
    days,
    group,
  });
  const corte = { key: "corte", name: "Corte" };
  const plan = { key: "plan", name: "Plan anual" };

  // Tres clientes del grupo «Corte» con 2 intervalos de 20 días (6 en el grupo, ≥ 5) y un quinto sin historial propio
  // suficiente. Otro grupo, «Plan anual», vuelve cada 60 días y domina el ciclo de todo el negocio.
  const clientes = [
    cli("g1", every("2026-01-01", 20, 3), corte),
    cli("g2", every("2026-01-03", 20, 3), corte),
    cli("g3", every("2026-01-05", 20, 3), corte),
    // X: solo UN intervalo propio (<3) → no puede usar el suyo; el de su servicio es de 20 días.
    cli("x", ["2026-05-20", "2026-06-05"], corte),
    ...["p1", "p2", "p3", "p4", "p5"].map((id, i) => cli(id, every(`2026-0${(i % 3) + 1}-01`, 60, 3), plan)),
  ];

  it("un cliente con pocos intervalos propios se mide con el ciclo de su servicio, no con el del negocio", () => {
    const r = computeRepurchase(clientes, ASOF);
    expect(r.reliable).toBe(true);
    expect(r.cycleLevels.group).toBeGreaterThanOrEqual(1);
    const x = r.reminders.list.find((c) => c.id === "x");
    // Su última visita fue el 2026-06-05 (25 días atrás): con 20 días de ciclo ya le toca; con ~60 (negocio) no.
    expect(x).toMatchObject({ cycleSource: "group", cycleGroup: "Corte" });
    expect(x!.cycleDays).toBeLessThan(30);
    expect(r.medianDays).toBeGreaterThan(30); // el ciclo del negocio es otro: la diferencia es la prueba
  });

  it("sin grupo (o con un grupo con pocos datos) salta al ciclo del negocio", () => {
    const sinGrupo = clientes.map((c) => (c.id === "x" ? { ...c, group: null } : c));
    const r = computeRepurchase(sinGrupo, ASOF);
    const x = r.reminders.list.find((c) => c.id === "x");
    expect(x).toBeUndefined(); // con el ciclo del negocio (~60 días) todavía no le toca
    expect(r.cycleLevels.group).toBeLessThan(computeRepurchase(clientes, ASOF).cycleLevels.group);
  });
});
