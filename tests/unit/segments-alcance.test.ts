import { describe, expect, it } from "vitest";
import { coincideConVer, evaluarAlcance, puedeAbrirseChat, resumirAlcance, type ContactoAlcance } from "@/lib/segments/alcance";
import { filtrosActivos, filtrosSchema, FILTROS_VACIOS, origenEfectivo, vistaPreviaSchema } from "@/lib/segments/filtros";
import { calcularVistaPrevia, type DepsVistaPrevia } from "@/server/segments/vista-previa";

/**
 * Segmentos (Paso 1): quién está listo y por qué se excluye al resto. Reglas puras, sin base de datos.
 */

const AHORA = new Date("2026-12-28T15:00:00Z");
const horas = (n: number) => new Date(AHORA.getTime() - n * 3_600_000);

function contacto(id: string, extra: Partial<ContactoAlcance> = {}): ContactoAlcance {
  return {
    id,
    channel: "whatsapp",
    waIdentity: `5198700${id.padStart(4, "0")}`,
    phone: `5198700${id.padStart(4, "0")}`,
    waUserId: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    optedOut: false,
    tieneChatReal: true,
    tienePrueba: false,
    ultimoEntrante: horas(2),
    ...extra,
  };
}

const ctx = (o: Partial<Parameters<typeof evaluarAlcance>[1]> = {}) => ({
  ignoradas: new Set<string>(),
  bajas: new Set<string>(),
  ahora: AHORA,
  modo: "plantilla" as const,
  ...o,
});

describe("evaluarAlcance", () => {
  it("dentro de las 24 h está listo por la ventana; fuera, solo con plantilla", () => {
    const r = evaluarAlcance([contacto("1"), contacto("2", { ultimoEntrante: horas(30) }), contacto("3", { ultimoEntrante: null })], ctx());
    expect(r.get("1")).toEqual({ listo: true, via: "ventana" });
    expect(r.get("2")).toEqual({ listo: true, via: "plantilla" });
    expect(r.get("3")).toEqual({ listo: true, via: "plantilla" });
  });

  it("en «mensaje libre» fuera de la ventana y sin chat queda excluido", () => {
    const r = evaluarAlcance(
      [contacto("1", { ultimoEntrante: horas(30) }), contacto("2", { tieneChatReal: false, ultimoEntrante: null }), contacto("3")],
      ctx({ modo: "libre" })
    );
    expect(r.get("1")).toEqual({ listo: false, motivo: "outside_window" });
    expect(r.get("2")).toEqual({ listo: false, motivo: "outside_window" });
    expect(r.get("3")).toEqual({ listo: true, via: "ventana" });
  });

  it("sin chat pero con teléfono se le abre con plantilla; sin teléfono ni chat no hay cómo", () => {
    const r = evaluarAlcance(
      [
        contacto("1", { tieneChatReal: false, ultimoEntrante: null }),
        contacto("2", { tieneChatReal: false, ultimoEntrante: null, phone: null, waIdentity: "bsuid:ABC" }),
      ],
      ctx()
    );
    expect(r.get("1")).toEqual({ listo: true, via: "abre_chat" });
    expect(r.get("2")).toEqual({ listo: false, motivo: "unreachable" });
  });

  it("un contacto con solo chat del Laboratorio no recibe nada real", () => {
    const r = evaluarAlcance([contacto("1", { tieneChatReal: false, tienePrueba: true, ultimoEntrante: null })], ctx());
    expect(r.get("1")).toEqual({ listo: false, motivo: "test_only" });
  });

  it("la baja y los números ignorados se respetan, y la ignorada gana sobre la baja", () => {
    const r = evaluarAlcance(
      [contacto("1", { optedOut: true }), contacto("2"), contacto("3", { optedOut: true })],
      ctx({ ignoradas: new Set(["51987000003"]) })
    );
    expect(r.get("1")).toEqual({ listo: false, motivo: "opted_out" });
    expect(r.get("2")).toEqual({ listo: true, via: "ventana" });
    expect(r.get("3")).toEqual({ listo: false, motivo: "ignored" });
  });

  it("si la baja la pidió OTRO registro de la misma persona, este tampoco recibe", () => {
    // Otro registro (que no entra en el segmento) con el mismo teléfono pidió la baja.
    const r = evaluarAlcance([contacto("1")], ctx({ bajas: new Set(["51987000001"]) }));
    expect(r.get("1")).toEqual({ listo: false, motivo: "opted_out" });
  });

  it("teléfono y BSUID de la misma persona cuentan una sola vez, y gana el que tiene chat y teléfono", () => {
    const conTelefono = contacto("1", { waUserId: "XYZ" });
    const soBsuid = contacto("2", { phone: null, waIdentity: "bsuid:XYZ", waUserId: "XYZ", createdAt: new Date("2025-01-01T00:00:00Z") });
    const r = evaluarAlcance([soBsuid, conTelefono], ctx());
    expect(r.get("1")).toEqual({ listo: true, via: "ventana" });
    expect(r.get("2")).toEqual({ listo: false, motivo: "duplicate" });
  });

  it("los repetidos se unen en cadena (A=B por teléfono, B=C por BSUID)", () => {
    const a = contacto("1");
    const b = contacto("2", { phone: a.phone, waIdentity: "bsuid:K", waUserId: "K" });
    const c = contacto("3", { phone: null, waIdentity: "bsuid:K", waUserId: "K" });
    const r = evaluarAlcance([a, b, c], ctx());
    const listos = [...r.values()].filter((x) => x.listo);
    expect(listos).toHaveLength(1);
    expect([...r.values()].filter((x) => !x.listo && x.motivo === "duplicate")).toHaveLength(2);
  });

  it("personas distintas no se mezclan", () => {
    const r = evaluarAlcance([contacto("1"), contacto("2"), contacto("3")], ctx());
    expect([...r.values()].every((x) => x.listo)).toBe(true);
  });
});

describe("resumirAlcance", () => {
  it("los motivos suman exactamente los excluidos", () => {
    const r = evaluarAlcance(
      [contacto("1"), contacto("2", { ultimoEntrante: horas(40) }), contacto("3", { optedOut: true }), contacto("4", { tieneChatReal: false, tienePrueba: true })],
      ctx()
    );
    const s = resumirAlcance(r.values());
    expect(s.coinciden).toBe(4);
    expect(s.listos).toBe(2);
    expect(s.excluidos).toBe(2);
    expect(Object.values(s.porMotivo).reduce((a, b) => a + b, 0)).toBe(s.excluidos);
    expect(s.porVia).toEqual({ enVentana: 1, soloPlantilla: 1, abreChat: 0 });
  });

  it("coincideConVer separa listos, excluidos y un motivo", () => {
    expect(coincideConVer({ listo: true, via: "ventana" }, "listos")).toBe(true);
    expect(coincideConVer({ listo: true, via: "ventana" }, "excluidos")).toBe(false);
    expect(coincideConVer({ listo: false, motivo: "opted_out" }, "opted_out")).toBe(true);
    expect(coincideConVer({ listo: false, motivo: "opted_out" }, "ignored")).toBe(false);
  });

  it("puedeAbrirseChat: un teléfono sí; una identidad con «:» sin teléfono no", () => {
    expect(puedeAbrirseChat({ phone: "51987654321", waIdentity: "51987654321" })).toBe(true);
    expect(puedeAbrirseChat({ phone: null, waIdentity: "51987654321" })).toBe(true);
    expect(puedeAbrirseChat({ phone: null, waIdentity: "bsuid:ABC" })).toBe(false);
  });
});

describe("filtros", () => {
  it("los valores por defecto no filtran nada y el esquema rechaza campos desconocidos", () => {
    expect(filtrosActivos(FILTROS_VACIOS)).toBe(0);
    expect(filtrosSchema.safeParse({ cliente: "si", algo: 1 }).success).toBe(false);
    expect(filtrosSchema.safeParse({ consultaHaceDias: 9999 }).success).toBe(false);
    expect(vistaPreviaSchema.parse({}).porPagina).toBe(25);
    expect(vistaPreviaSchema.safeParse({ porPagina: 5000 }).success).toBe(false);
  });

  it("anuncio o campaña elegidos implican «viene de un anuncio»; con «sin anuncio» se contradicen", () => {
    expect(origenEfectivo({ origen: "cualquiera", anuncioId: "x" })).toEqual({ origen: "anuncio", imposible: false });
    expect(origenEfectivo({ origen: "sin_anuncio", campanaId: "c" })).toEqual({ origen: "sin_anuncio", imposible: true });
    expect(origenEfectivo({ origen: "cualquiera" })).toEqual({ origen: "cualquiera", imposible: false });
  });
});

describe("calcularVistaPrevia (con dobles, sin base de datos)", () => {
  const filas = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: String(i + 1),
      nombre: `Cliente ${i + 1}`,
      channel: "whatsapp" as const,
      waIdentity: `5198700${String(i + 1).padStart(4, "0")}`,
      phone: `5198700${String(i + 1).padStart(4, "0")}`,
      waUserId: null,
      optedOutAt: i === 1 ? new Date("2026-06-01T00:00:00Z") : null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      convId: "cv",
      ultimoEntrante: horas(1),
      tienePrueba: false,
    }));

  const deps = (n: number, truncado = false): DepsVistaPrevia => ({
    ahora: () => AHORA,
    coincidentes: async () => ({ filas: filas(n), truncado }),
    ignoradas: async () => new Set(),
    bajas: async () => new Set(),
    detalle: async (_org, ids) =>
      new Map(ids.map((id) => [id, { esCliente: false, origen: null, ultimaCita: null, comprado: null, interes: null }])),
  });

  it("cuenta, pagina y reparte los excluidos por motivo", async () => {
    const r = await calcularVistaPrevia("org_1", vistaPreviaSchema.parse({ porPagina: 2, pagina: 2 }), deps(5));
    expect(r.totales).toEqual({ coinciden: 5, listos: 4, excluidos: 1 });
    expect(r.excluidos.opted_out).toBe(1);
    expect(r.lista.total).toBe(5);
    expect(r.lista.items.map((i) => i.id)).toEqual(["3", "4"]);
  });

  it("«ver» solo excluidos devuelve únicamente a quien quedó fuera, con su motivo", async () => {
    const r = await calcularVistaPrevia("org_1", vistaPreviaSchema.parse({ ver: "excluidos" }), deps(5));
    expect(r.lista.items).toHaveLength(1);
    expect(r.lista.items[0]).toMatchObject({ id: "2", estado: "excluido", motivo: "opted_out" });
  });

  it("un pedido imposible (anuncio + sin anuncio) devuelve ceros sin leer la base", async () => {
    let leyo = false;
    const d = { ...deps(5), coincidentes: async () => { leyo = true; return { filas: [], truncado: false }; } };
    const r = await calcularVistaPrevia(
      "org_1",
      vistaPreviaSchema.parse({ filtros: { origen: "sin_anuncio", anuncioId: "ad1" } }),
      d
    );
    expect(leyo).toBe(false);
    expect(r.totales.coinciden).toBe(0);
  });

  it("si no se puede leer la lista de ignorados, falla (no muestra «listos»)", async () => {
    const d = { ...deps(3), ignoradas: async () => { throw new Error("base caída"); } };
    await expect(calcularVistaPrevia("org_1", vistaPreviaSchema.parse({}), d)).rejects.toThrow("base caída");
  });

  it("propaga la marca de truncado", async () => {
    const r = await calcularVistaPrevia("org_1", vistaPreviaSchema.parse({}), deps(3, true));
    expect(r.truncado).toBe(true);
  });
});
