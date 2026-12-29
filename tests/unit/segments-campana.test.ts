import { describe, expect, it } from "vitest";
import {
  AUTOPAUSA,
  crearCampanaSchema,
  debePausarPorFallos,
  duracionEstimadaMin,
  exigeConsentimiento,
  guardasDeFiltros,
  loteVencido,
  motivoOmisionTexto,
  resultadoDeEnvio,
  siguienteEstado,
  siguienteLote,
  SIN_GUARDAS,
} from "@/lib/segments/campana";
import { evaluarAlcance, type ContactoAlcance } from "@/lib/segments/alcance";
import { decidirEnvio } from "@/server/segments/campanas";

const ahora = new Date("2026-12-01T15:00:00Z");
const hace = (h: number) => new Date(ahora.getTime() - h * 3_600_000);

function contacto(id: string, extra: Partial<ContactoAlcance> = {}): ContactoAlcance {
  return {
    id,
    channel: "whatsapp",
    waIdentity: `5198${id.padStart(7, "0")}`,
    phone: `5198${id.padStart(7, "0")}`,
    waUserId: null,
    createdAt: hace(1000),
    optedOut: false,
    tieneChatReal: true,
    tienePrueba: false,
    ultimoEntrante: hace(2),
    ...extra,
  };
}
const ctx = { ignoradas: new Set<string>(), bajas: new Set<string>(), ahora, modo: "plantilla" as const };

describe("consentimiento: seguimiento (utilidad) vs. promoción (marketing)", () => {
  it("una promoción siempre exige el permiso; un seguimiento solo si el negocio lo pide", () => {
    expect(exigeConsentimiento("promocion", false)).toBe(true);
    expect(exigeConsentimiento("seguimiento", false)).toBe(false);
    expect(exigeConsentimiento("seguimiento", true)).toBe(true);
  });

  it("sin exigirlo, el permiso no excluye a nadie (el seguimiento sigue como en el Paso 1)", () => {
    const r = evaluarAlcance([contacto("1"), contacto("2", { consintio: true })], ctx);
    expect([...r.values()].every((a) => a.listo)).toBe(true);
  });

  it("exigiéndolo, quien no aceptó queda fuera con su motivo; quien aceptó, listo", () => {
    const r = evaluarAlcance([contacto("1"), contacto("2", { consintio: true })], { ...ctx, exigirConsentimiento: true });
    expect(r.get("1")).toEqual({ listo: false, motivo: "no_consent" });
    expect(r.get("2")?.listo).toBe(true);
  });

  it("la baja y los ignorados mandan sobre el permiso (se ve el motivo más fuerte)", () => {
    const c = contacto("3", { consintio: true, optedOut: true });
    expect(evaluarAlcance([c], { ...ctx, exigirConsentimiento: true }).get("3")).toEqual({ listo: false, motivo: "opted_out" });
  });

  it("una persona registrada dos veces acepta por cualquiera de sus registros", () => {
    const a = contacto("4", { waIdentity: "bsuid:W4", phone: null, waUserId: "W4", consintio: true, tieneChatReal: false, createdAt: hace(5) });
    const b = contacto("5", { phone: "519800000", waIdentity: "519800000", waUserId: "W4", consintio: false });
    const r = evaluarAlcance([a, b], { ...ctx, exigirConsentimiento: true });
    // Los dos son la misma persona (comparten el BSUID) y uno aceptó: ninguno cae por «sin permiso»; queda uno solo (el otro, repetido).
    expect([...r.values()].some((x) => !x.listo && x.motivo === "no_consent")).toBe(false);
    expect([...r.values()].filter((x) => x.listo)).toHaveLength(1);
  });
});

describe("estados de la campaña", () => {
  it("las transiciones permitidas", () => {
    expect(siguienteEstado("borrador", "lanzar")).toBe("en_curso");
    expect(siguienteEstado("borrador", "lanzar", { programada: true })).toBe("programada");
    expect(siguienteEstado("en_curso", "pausar")).toBe("pausada");
    expect(siguienteEstado("programada", "pausar")).toBe("pausada");
    expect(siguienteEstado("pausada", "reanudar")).toBe("en_curso");
    for (const e of ["borrador", "programada", "en_curso", "pausada"] as const) expect(siguienteEstado(e, "cancelar")).toBe("cancelada");
  });

  it("lo que NO se puede: relanzar, reanudar lo que corre, tocar lo terminado", () => {
    expect(siguienteEstado("en_curso", "lanzar")).toBeNull();
    expect(siguienteEstado("en_curso", "reanudar")).toBeNull();
    expect(siguienteEstado("borrador", "pausar")).toBeNull();
    for (const e of ["cancelada", "completada"] as const) {
      for (const a of ["lanzar", "pausar", "reanudar", "cancelar"] as const) expect(siguienteEstado(e, a)).toBeNull();
    }
  });
});

describe("ritmo", () => {
  it("el lote toca cuando llegó su hora (o nunca se fijó)", () => {
    expect(loteVencido(null, ahora)).toBe(true);
    expect(loteVencido(new Date(ahora.getTime() + 1), ahora)).toBe(false);
    expect(loteVencido(ahora, ahora)).toBe(true);
    expect(siguienteLote(ahora, 300).getTime() - ahora.getTime()).toBe(300_000);
  });

  it("la duración estimada cuenta los lotes y no el último intervalo", () => {
    expect(duracionEstimadaMin(0, 10, 300)).toBe(0);
    expect(duracionEstimadaMin(10, 10, 300)).toBe(0);
    expect(duracionEstimadaMin(25, 10, 300)).toBe(10); // 3 lotes: 2 intervalos de 5 min
  });

  it("los límites del ritmo y del tope se validan", () => {
    const ok = { nombre: "Reactivar", flujoId: "aut_1" };
    expect(crearCampanaSchema.safeParse(ok).success).toBe(true);
    expect(crearCampanaSchema.safeParse({ ...ok, loteTamano: 0 }).success).toBe(false);
    expect(crearCampanaSchema.safeParse({ ...ok, loteTamano: 51 }).success).toBe(false);
    expect(crearCampanaSchema.safeParse({ ...ok, intervaloSegundos: 30 }).success).toBe(false);
    expect(crearCampanaSchema.safeParse({ ...ok, maxDestinatarios: 5001 }).success).toBe(false);
    expect(crearCampanaSchema.safeParse({ ...ok, nombre: "  " }).success).toBe(false);
    expect(crearCampanaSchema.safeParse({ ...ok, organizationId: "org_x" }).success).toBe(false); // nunca viene del cliente
  });

  it("la autopausa necesita volumen y una proporción alta de fallos", () => {
    expect(debePausarPorFallos({ enviados: 0, fallidos: AUTOPAUSA.minResueltos - 1 })).toBe(false);
    expect(debePausarPorFallos({ enviados: 5, fallidos: 5 })).toBe(true);
    expect(debePausarPorFallos({ enviados: 50, fallidos: 5 })).toBe(false);
  });
});

describe("resultado de un envío (lo que dice la cola)", () => {
  it("en cola o en proceso: todavía nada", () => {
    expect(resultadoDeEnvio({ status: "pending", error: null })).toBeNull();
    expect(resultadoDeEnvio({ status: "processing", error: null })).toBeNull();
  });
  it("completada = enviado; fallida = fallido con el detalle", () => {
    expect(resultadoDeEnvio({ status: "completed", error: null })?.estado).toBe("enviado");
    expect(resultadoDeEnvio({ status: "failed", error: "131049: ecosystem" })).toMatchObject({ estado: "fallido", detalle: "131049: ecosystem" });
  });
  it("cancelada se traduce a su motivo de negocio", () => {
    const m = (error: string) => resultadoDeEnvio({ status: "cancelled", error });
    expect(m("skipped_opt_out")).toMatchObject({ estado: "omitido", motivo: "opted_out" });
    expect(m("skipped_rate_limit")).toMatchObject({ motivo: "rate_limit" });
    expect(m("skipped_no_credit")).toMatchObject({ motivo: "no_credit" });
    expect(m("flow_inactive")).toMatchObject({ motivo: "flow_inactive" });
    expect(m("campaign_cancelled")).toMatchObject({ motivo: "campaign_cancelled" });
    expect(m("algo raro")).toMatchObject({ estado: "omitido", motivo: "run_cancelled" });
    expect(motivoOmisionTexto("rate_limit")).toMatch(/mensajes automáticos/);
    expect(motivoOmisionTexto("nuevo_codigo")).toBe("nuevo_codigo");
  });
});

describe("decidirEnvio: se vuelve a mirar AL ENVIAR", () => {
  const base = {
    contactId: "1",
    channel: "whatsapp" as const,
    waIdentity: "51980000001",
    phone: "51980000001",
    waUserId: null,
    createdAt: hace(1000),
    optedOutAt: null,
    consentAt: null,
    convId: "cv_1",
    ultimoEntrante: hace(40),
    tienePrueba: false,
    campanaReciente: false,
  };
  const c = { ignoradas: new Set<string>(), bajas: new Set<string>(), ahora, modo: "plantilla" as const, exigirConsentimiento: false, flujoAbreChat: true };

  it("lo normal sale, con su vía", () => {
    expect(decidirEnvio(base, c)).toEqual({ ok: true, via: "plantilla" });
  });
  it("una baja posterior a la audiencia lo detiene", () => {
    expect(decidirEnvio({ ...base, optedOutAt: ahora }, c)).toEqual({ ok: false, motivo: "opted_out" });
  });
  it("un número ignorado después lo detiene", () => {
    expect(decidirEnvio(base, { ...c, ignoradas: new Set(["51980000001"]) })).toEqual({ ok: false, motivo: "ignored" });
  });
  it("promoción sin permiso: no sale; con permiso, sí", () => {
    expect(decidirEnvio(base, { ...c, exigirConsentimiento: true })).toEqual({ ok: false, motivo: "no_consent" });
    expect(decidirEnvio({ ...base, consentAt: hace(10) }, { ...c, exigirConsentimiento: true })).toMatchObject({ ok: true });
  });
  it("en «mensaje libre», fuera de las 24 h no sale", () => {
    expect(decidirEnvio(base, { ...c, modo: "libre" })).toEqual({ ok: false, motivo: "outside_window" });
  });
  it("otra campaña reciente, sin chat con un flujo que no lo abre, o contacto inexistente", () => {
    expect(decidirEnvio({ ...base, campanaReciente: true }, c)).toEqual({ ok: false, motivo: "recent_campaign" });
    expect(decidirEnvio({ ...base, convId: null, ultimoEntrante: null }, { ...c, flujoAbreChat: false })).toEqual({ ok: false, motivo: "needs_template" });
    expect(decidirEnvio({ ...base, convId: null, ultimoEntrante: null }, c)).toEqual({ ok: true, via: "abre_chat" });
    expect(decidirEnvio(undefined, c)).toEqual({ ok: false, motivo: "no_longer_reachable" });
  });
  it("un contacto que solo existe en el Laboratorio jamás recibe nada", () => {
    expect(decidirEnvio({ ...base, convId: null, tienePrueba: true }, c)).toEqual({ ok: false, motivo: "test_only" });
  });
});

describe("filtros que se vuelven a mirar al enviar (agendó, pagó, escribió de nuevo)", () => {
  const base = {
    contactId: "1",
    channel: "whatsapp" as const,
    waIdentity: "51980000001",
    phone: "51980000001",
    waUserId: null,
    createdAt: hace(1000),
    optedOutAt: null,
    consentAt: null,
    convId: "cv_1",
    ultimoEntrante: hace(72),
    tienePrueba: false,
    campanaReciente: false,
  };
  const c = { ignoradas: new Set<string>(), bajas: new Set<string>(), ahora, modo: "plantilla" as const, exigirConsentimiento: false, flujoAbreChat: true };
  const g = guardasDeFiltros({ cliente: "no", agenda: "no_agendo", consultaHaceDias: 2 });

  it("las guardas salen de los filtros guardados; sin filtros no hay guardas", () => {
    expect(g).toEqual({ sinCita: true, sinVenta: true, minimoDias: 2 });
    expect(guardasDeFiltros({ cliente: "cualquiera", agenda: "con_cita", consultaHaceDias: 0 })).toEqual(SIN_GUARDAS);
  });
  it("quien agendó después de crear la campaña no sale; una cita cancelada no cuenta", () => {
    expect(decidirEnvio({ ...base, yaAgendo: true }, { ...c, guardas: g })).toEqual({ ok: false, motivo: "already_booked" });
    expect(decidirEnvio({ ...base, yaAgendo: false }, { ...c, guardas: g })).toEqual({ ok: true, via: "plantilla" });
  });
  it("quien pagó o asistió después no sale (ya es cliente)", () => {
    expect(decidirEnvio({ ...base, esCliente: true }, { ...c, guardas: g })).toEqual({ ok: false, motivo: "already_client" });
    // Si el filtro permitía clientes, no se le excluye por serlo.
    expect(decidirEnvio({ ...base, esCliente: true }, { ...c, guardas: { ...g, sinVenta: false } })).toMatchObject({ ok: true });
  });
  it("quien volvió a escribir dentro de la ventana mínima ya tiene la conversación abierta", () => {
    expect(decidirEnvio({ ...base, ultimoEntrante: hace(5) }, { ...c, guardas: g })).toEqual({ ok: false, motivo: "wrote_again" });
    expect(decidirEnvio({ ...base, ultimoEntrante: hace(47) }, { ...c, guardas: g })).toEqual({ ok: false, motivo: "wrote_again" });
    expect(decidirEnvio({ ...base, ultimoEntrante: hace(49) }, { ...c, guardas: g })).toMatchObject({ ok: true });
  });
  it("la baja, el ignorado y el enfriamiento mandan igual con las guardas puestas", () => {
    expect(decidirEnvio({ ...base, optedOutAt: ahora }, { ...c, guardas: g })).toEqual({ ok: false, motivo: "opted_out" });
    expect(decidirEnvio({ ...base, campanaReciente: true }, { ...c, guardas: g })).toEqual({ ok: false, motivo: "recent_campaign" });
  });
  it("sin guardas (campañas anteriores) solo se mira el alcance, como antes", () => {
    expect(decidirEnvio({ ...base, yaAgendo: true, esCliente: true, ultimoEntrante: hace(1) }, c)).toMatchObject({ ok: true });
  });
  it("el enfriamiento es configurable: por defecto 7 días, de 0 a 90", () => {
    const base2 = { nombre: "x", flujoId: "f" };
    expect(crearCampanaSchema.parse(base2).enfriamientoDias).toBe(7);
    expect(crearCampanaSchema.parse({ ...base2, enfriamientoDias: 0 }).enfriamientoDias).toBe(0);
    expect(() => crearCampanaSchema.parse({ ...base2, enfriamientoDias: 91 })).toThrow();
    expect(() => crearCampanaSchema.parse({ ...base2, enfriamientoDias: -1 })).toThrow();
  });
  it("los motivos nuevos se dicen en lenguaje de negocio", () => {
    expect(motivoOmisionTexto("already_booked")).toBe("Ya agendó una cita");
    expect(motivoOmisionTexto("already_client")).toBe("Ya es cliente");
    expect(motivoOmisionTexto("wrote_again")).toBe("Volvió a escribir hace poco");
  });
});
