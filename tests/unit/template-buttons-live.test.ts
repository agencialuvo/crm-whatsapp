import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Plantillas con botones de respuesta rápida («Sí, agendar» / «No por ahora») contra PostgreSQL REAL (`pnpm test:db`):
 * crearlas, enviarlas con el `payload` de cada botón, leer los botones que Meta aprobó al sincronizar y conservarlos al
 * editar. La Graph API se simula reemplazando `fetch`: NO se crea ni se envía nada en Meta. Crea su propia
 * organización y la borra al final.
 */
const live = process.env.RUN_DB_TESTS === "1";

if (live && !process.env.DATABASE_URL) {
  for (const l of readFileSync(".env", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(l.trim());
    if (m && !(m[1]! in process.env)) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
}

const holder = vi.hoisted(() => ({ org: "" }));

vi.mock("@/server/whatsapp/credentials", async (orig) => {
  const real = await orig<typeof import("@/server/whatsapp/credentials")>();
  return {
    ...real,
    getCredentialsByOrg: async () => ({
      organizationId: holder.org,
      phoneNumberId: "pn_botones",
      wabaId: "waba_botones",
      token: "token-falso",
      status: "connected",
    }),
  };
});

describe.skipIf(!live)("plantillas con botones contra Postgres", () => {
  let db: ReturnType<(typeof import("@/lib/db"))["getDb"]>;
  let schema: (typeof import("@/lib/db"))["schema"];
  let eq: (typeof import("drizzle-orm"))["eq"];
  let templates: typeof import("@/server/whatsapp/templates");

  const tag = Date.now().toString(36);
  const org = `org_tb${tag}`;
  holder.org = org;
  const realFetch = globalThis.fetch;
  type Llamada = { url: string; method: string; body: Record<string, unknown> | null };
  const llamadas: Llamada[] = [];
  let remotas: unknown[] = [];
  let n = 0;

  beforeAll(async () => {
    ({ eq } = await import("drizzle-orm"));
    const l = await import("@/lib/db");
    db = l.getDb();
    schema = l.schema;
    templates = await import("@/server/whatsapp/templates");
    await db.insert(schema.organization).values({ id: org, name: `Botones live ${tag}` });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!/graph|message_templates|\/messages/.test(url) || /127\.0\.0\.1|localhost:5/.test(url)) return realFetch(input, init);
      const method = (init?.method ?? "GET").toUpperCase();
      llamadas.push({ url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
      if (/\/messages(\?|$)/.test(url)) return new Response(JSON.stringify({ messages: [{ id: `wamid.tb${tag}.${n++}` }] }), { status: 200 });
      if (/message_templates/.test(url) && method === "GET") return new Response(JSON.stringify({ data: remotas }), { status: 200 });
      return new Response(JSON.stringify({ id: `tplmeta_${tag}_${n++}`, status: "PENDING" }), { status: 200 });
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    if (!db) return;
    await db.delete(schema.organization).where(eq(schema.organization.id, org));
  });

  const botones = [{ text: "Sí, agendar" }, { text: "No por ahora" }];
  const ultima = () => llamadas[llamadas.length - 1]!;

  it("crear: manda los botones de respuesta rápida a Meta y los guarda; sin botones no manda el componente", async () => {
    const t = await templates.createTemplate(org, { name: `Seguimiento ${tag}`, language: "es", category: "UTILITY", body: "Hola {{1}}, ¿agendamos?", buttons: botones });
    const comps = (ultima().body as { components: { type: string; buttons?: unknown[] }[] }).components;
    expect(comps.map((c) => c.type)).toEqual(["BODY", "BUTTONS"]);
    expect(comps[1]!.buttons).toEqual([
      { type: "QUICK_REPLY", text: "Sí, agendar" },
      { type: "QUICK_REPLY", text: "No por ahora" },
    ]);
    expect(t.buttons).toEqual(botones);

    const plano = await templates.createTemplate(org, { name: `Sin botones ${tag}`, language: "es", category: "UTILITY", body: "Hola {{1}}" });
    expect((ultima().body as { components: { type: string }[] }).components.map((c) => c.type)).toEqual(["BODY"]);
    expect(plano.buttons).toBeNull();
  });

  it("crear: rechaza más de 3 botones, repetidos o demasiado largos, sin llamar a Meta", async () => {
    const antes = llamadas.length;
    const base = { name: `Mal ${tag}`, language: "es", category: "UTILITY", body: "Hola" };
    await expect(templates.createTemplate(org, { ...base, buttons: [1, 2, 3, 4].map((i) => ({ text: `b${i}` })) })).rejects.toMatchObject({ code: "invalid" });
    await expect(templates.createTemplate(org, { ...base, buttons: [{ text: "Sí" }, { text: "sí" }] })).rejects.toMatchObject({ code: "invalid" });
    await expect(templates.createTemplate(org, { ...base, buttons: [{ text: "x".repeat(26) }] })).rejects.toMatchObject({ code: "invalid" });
    expect(llamadas.length).toBe(antes);
  });

  async function chat(clave: string) {
    const phone = `5194${tag.replace(/\D/g, "").padEnd(3, "1").slice(0, 3)}${String(clave.charCodeAt(0)).padStart(4, "0")}`;
    await db.insert(schema.contact).values({ id: `ct_${clave}${tag}`, organizationId: org, waIdentity: phone, phone, name: `Contacto ${clave}` });
    await db.insert(schema.conversation).values({ id: `cv_${clave}${tag}`, organizationId: org, contactId: `ct_${clave}${tag}`, lastInboundAt: new Date(Date.now() - 72 * 3_600_000) });
    return `cv_${clave}${tag}`;
  }
  async function aprobada(id: string, name: string, body: string, buttons: unknown) {
    await db.insert(schema.template).values({ id, organizationId: org, name, language: "es", category: "UTILITY", body, status: "approved", buttons: buttons as never, waTemplateId: `meta_${id}` });
  }

  it("enviar: la plantilla aprobada sale con el payload de cada botón; sin botones, el envío no cambia", async () => {
    const conv = await chat("A");
    await aprobada(`tpl_c${tag}`, `con_botones_${tag}`, "Hola {{1}}", botones);
    await aprobada(`tpl_s${tag}`, `plano_aprobado_${tag}`, "Hola {{1}}", null);
    await aprobada(`tpl_f${tag}`, `fija_${tag}`, "Hola, tenemos lugar", botones); // sin variables y con botones

    await templates.sendTemplate({ organizationId: org, conversationId: conv, templateId: `tpl_c${tag}`, variables: ["Ana"] });
    const conBotones = (ultima().body as { template: { components: unknown[] } }).template.components;
    expect(conBotones).toEqual([
      { type: "body", parameters: [{ type: "text", text: "Ana" }] },
      { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "seg_si" }] },
      { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "seg_no" }] },
    ]);

    await templates.sendTemplate({ organizationId: org, conversationId: conv, templateId: `tpl_s${tag}`, variables: ["Ana"] });
    expect((ultima().body as { template: { components: unknown[] } }).template.components).toEqual([{ type: "body", parameters: [{ type: "text", text: "Ana" }] }]);

    await templates.sendTemplate({ organizationId: org, conversationId: conv, templateId: `tpl_f${tag}` });
    const soloBotones = (ultima().body as { template: { components: { type: string }[] } }).template.components;
    expect(soloBotones.map((c) => c.type)).toEqual(["button", "button"]);
  });

  it("sincronizar: lee los botones que Meta aprobó (solo respuesta rápida) y los quita si ya no están", async () => {
    await aprobada(`tpl_y${tag}`, `sync_${tag}`, "Hola {{1}}", null);
    remotas = [
      {
        id: `meta_tpl_y${tag}`,
        name: `sync_${tag}`,
        language: "es",
        status: "APPROVED",
        category: "UTILITY",
        components: [
          { type: "BODY", text: "Hola {{1}}" },
          { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Sí, agendar" }, { type: "URL", text: "Web", url: "https://x.com" }, { type: "QUICK_REPLY", text: "No por ahora" }] },
        ],
      },
    ];
    expect((await templates.syncTemplates(org)).updated).toBeGreaterThanOrEqual(1);
    const [fila] = await db.select().from(schema.template).where(eq(schema.template.id, `tpl_y${tag}`));
    expect(fila!.buttons).toEqual(botones);

    // Sin cambios: no vuelve a escribir.
    const segunda = await templates.syncTemplates(org);
    expect(segunda.updated).toBe(0);

    // Meta ya no trae los botones.
    remotas = [{ id: `meta_tpl_y${tag}`, name: `sync_${tag}`, language: "es", status: "APPROVED", category: "UTILITY", components: [{ type: "BODY", text: "Hola {{1}}" }] }];
    await templates.syncTemplates(org);
    const [sin] = await db.select().from(schema.template).where(eq(schema.template.id, `tpl_y${tag}`));
    expect(sin!.buttons).toBeNull();
  });

  it("editar el texto conserva los botones en lo que se manda a Meta", async () => {
    await aprobada(`tpl_e${tag}`, `edit_${tag}`, "Hola {{1}}", botones);
    await templates.editTemplate(org, `tpl_e${tag}`, { category: "UTILITY", body: "Hola {{1}}, ¿te agendo?" });
    const comps = (ultima().body as { components: { type: string; buttons?: unknown[] }[] }).components;
    expect(comps.map((c) => c.type)).toEqual(["BODY", "BUTTONS"]);
    expect(comps[1]!.buttons).toHaveLength(2);
    const [fila] = await db.select().from(schema.template).where(eq(schema.template.id, `tpl_e${tag}`));
    expect(fila!.buttons).toEqual(botones); // la edición no los pierde en la base
  });

  describe("etiqueta visible personalizada con propósito interno fijo", () => {
    const propios = [
      { text: "Reservar cita", purpose: "si" as const },
      { text: "Más adelante", purpose: "no" as const },
    ];

    it("crear: a Meta va el texto elegido, se guarda con su propósito y la tarjeta lo devuelve", async () => {
      const t = await templates.createTemplate(org, { name: `Propios ${tag}`, language: "es", category: "UTILITY", body: "Hola {{1}}, ¿agendamos?", buttons: propios });
      const comps = (ultima().body as { components: { type: string; buttons?: unknown[] }[] }).components;
      expect(comps[1]!.buttons).toEqual([
        { type: "QUICK_REPLY", text: "Reservar cita" },
        { type: "QUICK_REPLY", text: "Más adelante" },
      ]); // el propósito es interno: no viaja a Meta
      expect(t.buttons).toEqual(propios);
      expect(templates.serializeTemplate(t).buttons).toEqual(propios);
    });

    it("crear: limpia el texto, y rechaza vacío, > 20 en seguimiento, propósitos repetidos o propósito inventado", async () => {
      const t = await templates.createTemplate(org, { name: `Limpios ${tag}`, language: "es", category: "UTILITY", body: "Hola", buttons: [{ text: "  Reservar \n  cita ", purpose: "si" }] });
      expect(t.buttons).toEqual([{ text: "Reservar cita", purpose: "si" }]);
      const antes = llamadas.length;
      const base = { name: `Malos ${tag}`, language: "es", category: "UTILITY", body: "Hola" };
      await expect(templates.createTemplate(org, { ...base, buttons: [{ text: "   ", purpose: "si" }] })).rejects.toMatchObject({ code: "invalid" });
      await expect(templates.createTemplate(org, { ...base, buttons: [{ text: "x".repeat(21), purpose: "si" }] })).rejects.toMatchObject({ code: "invalid" });
      await expect(templates.createTemplate(org, { ...base, buttons: [{ text: "Uno", purpose: "si" }, { text: "Dos", purpose: "si" }] })).rejects.toMatchObject({ code: "invalid" });
      await expect(templates.createTemplate(org, { ...base, buttons: [{ text: "Uno", purpose: "tal" as never }] })).rejects.toMatchObject({ code: "invalid" });
      // un botón común (sin propósito) sí puede llegar a 25
      await templates.createTemplate(org, { ...base, name: `Largo ${tag}`, buttons: [{ text: "x".repeat(25) }] });
      expect(llamadas.length).toBe(antes + 1);
    });

    it("enviar: el payload es el del propósito aunque el texto sea otro", async () => {
      const conv = await chat("P");
      await aprobada(`tpl_p${tag}`, `propios_aprobada_${tag}`, "Hola {{1}}", propios);
      await templates.sendTemplate({ organizationId: org, conversationId: conv, templateId: `tpl_p${tag}`, variables: ["Ana"] });
      expect((ultima().body as { template: { components: unknown[] } }).template.components).toEqual([
        { type: "body", parameters: [{ type: "text", text: "Ana" }] },
        { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "seg_si" }] },
        { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "seg_no" }] },
      ]);
    });

    it("sincronizar: Meta solo trae el texto y el propósito guardado se conserva; sin cambios no reescribe", async () => {
      await aprobada(`tpl_q${tag}`, `sync_propios_${tag}`, "Hola {{1}}", propios);
      remotas = [
        {
          id: `meta_tpl_q${tag}`,
          name: `sync_propios_${tag}`,
          language: "es",
          status: "APPROVED",
          category: "UTILITY",
          components: [{ type: "BODY", text: "Hola {{1}}" }, { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Reservar cita" }, { type: "QUICK_REPLY", text: "Más adelante" }] }],
        },
      ];
      expect((await templates.syncTemplates(org)).updated).toBe(0);
      const [fila] = await db.select().from(schema.template).where(eq(schema.template.id, `tpl_q${tag}`));
      expect(fila!.buttons).toEqual(propios);
    });

    it("editar el texto conserva los botones con su propósito", async () => {
      await aprobada(`tpl_r${tag}`, `edit_propios_${tag}`, "Hola {{1}}", propios);
      await templates.editTemplate(org, `tpl_r${tag}`, { category: "UTILITY", body: "Hola {{1}}, ¿te agendo?" });
      const comps = (ultima().body as { components: { type: string; buttons?: unknown[] }[] }).components;
      expect(comps[1]!.buttons).toEqual([
        { type: "QUICK_REPLY", text: "Reservar cita" },
        { type: "QUICK_REPLY", text: "Más adelante" },
      ]);
      const [fila] = await db.select().from(schema.template).where(eq(schema.template.id, `tpl_r${tag}`));
      expect(fila!.buttons).toEqual(propios);
    });
  });
});
