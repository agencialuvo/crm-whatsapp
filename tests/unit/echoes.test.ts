import { describe, expect, it, vi } from "vitest";
import { mediaInputFrom } from "@/server/inbox/ingest";
import type { WebhookMessage } from "@/server/inbox/webhook";

/**
 * 008 — Parser tolerante de adjuntos del webhook (entrantes y echoes).
 * La integración completa (echo → hilo + pausa de IA) se ejercita en el
 * self-test E2E (scripts/e2e-selftest.mjs, sección 008).
 */
describe("mediaInputFrom (008)", () => {
  const base = { id: "wamid.x", timestamp: "1722800000" };

  it("imagen con media id → asset pending con mime y caption", () => {
    const msg: WebhookMessage = {
      ...base,
      type: "image",
      image: { id: "media9", mime_type: "image/jpeg", caption: "mira esto" },
    };
    expect(mediaInputFrom(msg)).toMatchObject({
      kind: "image",
      waMediaId: "media9",
      mimeType: "image/jpeg",
      caption: "mira esto",
      fetchStatus: "pending",
    });
  });

  it("documento conserva filename", () => {
    const msg: WebhookMessage = {
      ...base,
      type: "document",
      document: { id: "media10", mime_type: "application/pdf", filename: "cotizacion.pdf" },
    };
    expect(mediaInputFrom(msg)).toMatchObject({
      kind: "document",
      fileName: "cotizacion.pdf",
    });
  });

  it("media sin id (payload incompleto) → null, el mensaje se conserva sin adjunto", () => {
    const msg: WebhookMessage = { ...base, type: "image", image: {} };
    expect(mediaInputFrom(msg)).toBeNull();
  });

  it("ubicación válida → asset available con payload directo (sin binario)", () => {
    const msg: WebhookMessage = {
      ...base,
      type: "location",
      location: { latitude: 21.019, longitude: -101.257, name: "Oficina" },
    };
    expect(mediaInputFrom(msg)).toMatchObject({
      kind: "location",
      waMediaId: null,
      fetchStatus: "available",
      payload: { latitude: 21.019, longitude: -101.257, name: "Oficina" },
    });
  });

  it("ubicación sin coordenadas numéricas → null (tolerante, no revienta)", () => {
    const msg: WebhookMessage = {
      ...base,
      type: "location",
      location: { name: "??" },
    };
    expect(mediaInputFrom(msg)).toBeNull();
  });

  it("contacto compartido → asset available con la lista como payload", () => {
    const msg: WebhookMessage = {
      ...base,
      type: "contacts",
      contacts: [{ name: { formatted_name: "Xavier" }, phones: [{ phone: "+52123" }] }],
    };
    expect(mediaInputFrom(msg)).toMatchObject({
      kind: "contacts",
      fetchStatus: "available",
    });
  });

  it("texto plano → null", () => {
    const msg: WebhookMessage = { ...base, type: "text", text: { body: "hola" } };
    expect(mediaInputFrom(msg)).toBeNull();
  });
});

/**
 * Ecos descartados: el registro lleva solo la FORMA del evento (id, tipo, nombres de campos, ids de la cuenta), nunca
 * texto, teléfonos ni valores. El Paso 2 (resolver el destinatario) espera a ver un eco real con estos datos.
 */
describe("ecos descartados: metadatos seguros", () => {
  const value = {
    metadata: { display_phone_number: "5215512345678", phone_number_id: "pn_1" },
    contacts: [{ wa_id: "5215598765432", user_id: "BSUID.secreto", profile: { name: "Ana Pérez" } }],
  };

  it("resumenEcoDescartado solo expone nombres de campos y ids de la cuenta", async () => {
    const { resumenEcoDescartado } = await import("@/server/inbox/ingest");
    const echo: WebhookMessage = {
      id: "wamid.eco1",
      timestamp: "1722800000",
      type: "text",
      from: "5215512345678",
      text: { body: "mensaje privado del dueño" },
    };
    const r = resumenEcoDescartado(echo, value, "org_1");
    expect(r).toEqual({
      id: "wamid.eco1",
      type: "text",
      campos: ["from", "id", "text", "timestamp", "type"],
      camposContactos: ["profile", "user_id", "wa_id"],
      contactos: 1,
      phoneNumberId: "pn_1",
      organizationId: "org_1",
    });
    const dump = JSON.stringify(r);
    for (const secreto of ["mensaje privado", "5215512345678", "5215598765432", "BSUID.secreto", "Ana"]) {
      expect(dump).not.toContain(secreto);
    }
  });

  it("acota un tipo raro o larguísimo y tolera un evento vacío", async () => {
    const { resumenEcoDescartado } = await import("@/server/inbox/ingest");
    const raro = { id: "x", timestamp: "1", type: "<script>" + "a".repeat(100) } as WebhookMessage;
    const r = resumenEcoDescartado(raro, {}, null);
    expect(r.type).toMatch(/^[\w.:-]{1,40}$/);
    expect(r).toMatchObject({ contactos: 0, camposContactos: [], phoneNumberId: null, organizationId: null });
  });
});

describe("processEchoesValue: avisos al descartar", () => {
  it("sin destinatario y tipo no soportado avisan con metadatos, sin contenido ni PII, y no tocan la base", async () => {
    vi.resetModules();
    vi.doMock("@/server/whatsapp/credentials", () => ({
      getCredentialsByPhoneNumberId: async () => ({ organizationId: "org_1" }),
    }));
    const { processEchoesValue } = await import("@/server/inbox/ingest");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await processEchoesValue({
      metadata: { phone_number_id: "pn_1" },
      contacts: [{ wa_id: "5215598765432", profile: { name: "Ana" } }],
      message_echoes: [
        { id: "wamid.sd", timestamp: "1", type: "text", from: "5215512345678", text: { body: "texto privado" } },
        { id: "wamid.tipo", timestamp: "1", type: "reaction", from: "5215512345678", to: "5215598765432" },
      ],
    });
    expect(warn).toHaveBeenCalledTimes(2);
    const calls = warn.mock.calls as unknown as [string, Record<string, unknown>][];
    const [msg1, meta1] = calls[0]!;
    const [msg2, meta2] = calls[1]!;
    expect(msg1).toContain("sin destinatario");
    expect(meta1).toMatchObject({ id: "wamid.sd", type: "text", phoneNumberId: "pn_1", organizationId: "org_1" });
    expect(meta1.campos).toEqual(["from", "id", "text", "timestamp", "type"]);
    expect(msg2).toContain("tipo no soportado");
    expect(meta2).toMatchObject({ id: "wamid.tipo", type: "reaction", organizationId: "org_1" });
    const dump = JSON.stringify(warn.mock.calls);
    for (const secreto of ["texto privado", "5215512345678", "5215598765432", "Ana"]) {
      expect(dump).not.toContain(secreto);
    }
    warn.mockRestore();
    vi.doUnmock("@/server/whatsapp/credentials");
    vi.resetModules();
  });
});
