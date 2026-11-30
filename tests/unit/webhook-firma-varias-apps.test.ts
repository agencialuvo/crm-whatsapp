import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appSecretsOf, isValidSignature } from "@/server/inbox/webhook";
import { checkWebhookSignature } from "@/server/doctor/checks";

/**
 * Firma de los webhooks de Meta con `META_APP_SECRET`: uno o varios App Secrets (varias apps de Meta separadas por
 * comas). Cada app firma sus avisos con su propio secreto; basta con que la firma corresponda a uno.
 */
const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
const firma = (secret: string, raw = body) => `sha256=${createHmac("sha256", secret).update(raw, "utf8").digest("hex")}`;

describe("isValidSignature", () => {
  it("sin secreto la capa está apagada (compatibilidad: igual que antes)", () => {
    expect(isValidSignature(body, null, undefined)).toBe(true);
    expect(isValidSignature(body, null, "")).toBe(true);
    expect(isValidSignature(body, null, " , ")).toBe(true);
  });

  it("un solo secreto: igual que antes", () => {
    expect(isValidSignature(body, firma("secreto-a"), "secreto-a")).toBe(true);
    expect(isValidSignature(body, firma("otro"), "secreto-a")).toBe(false);
    expect(isValidSignature(body, null, "secreto-a")).toBe(false);
    expect(isValidSignature(body, "md5=abc", "secreto-a")).toBe(false);
  });

  it("varios secretos: acepta la firma de CUALQUIERA de las apps y rechaza la de una app ajena", () => {
    const varios = "secreto-a, secreto-b ,secreto-c";
    expect(isValidSignature(body, firma("secreto-a"), varios)).toBe(true);
    expect(isValidSignature(body, firma("secreto-b"), varios)).toBe(true);
    expect(isValidSignature(body, firma("secreto-c"), varios)).toBe(true);
    expect(isValidSignature(body, firma("intrusa"), varios)).toBe(false);
  });

  it("un cuerpo alterado no pasa aunque la firma sea de una app válida", () => {
    expect(isValidSignature(`${body} `, firma("secreto-a"), "secreto-a,secreto-b")).toBe(false);
  });

  it("appSecretsOf limpia espacios y entradas vacías", () => {
    expect(appSecretsOf(" a , ,b,")).toEqual(["a", "b"]);
    expect(appSecretsOf(undefined)).toEqual([]);
  });
});

describe("pnpm doctor — firma de los webhooks", () => {
  it("sin META_APP_SECRET (o con el marcador del ejemplo) avisa y dice dónde sacarlo", () => {
    for (const v of [undefined, "", "REEMPLAZA_secreto_de_la_app"]) {
      const r = checkWebhookSignature({ META_APP_SECRET: v });
      expect(r.status, String(v)).toBe("warn");
      expect(r.fix).toContain("Secreto de la app");
    }
  });

  it("con uno o varios secretos está bien y nunca imprime el valor", () => {
    const uno = checkWebhookSignature({ META_APP_SECRET: "s3cr3t-unico" });
    expect(uno.status).toBe("ok");
    expect(JSON.stringify(uno)).not.toContain("s3cr3t-unico");
    const varios = checkWebhookSignature({ META_APP_SECRET: "s3cr3t-a,s3cr3t-b" });
    expect(varios).toMatchObject({ status: "ok", detail: "firma comprobada con 2 apps de Meta" });
    expect(JSON.stringify(varios)).not.toContain("s3cr3t-a");
  });
});
