import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { MediaBlock } from "@/components/inbox/message-thread";
import { imageBlockView } from "@/lib/media-view";
import { hasLoneSurrogate, truncateText, truncateWithEllipsis } from "@/lib/safe-text";
import { sanitizeVarValue, VAR_VALUE_MAX_CHARS } from "@/lib/automation";
import { buildIntentPrompt } from "@/server/automation/intent";
import type { MessageMediaDto } from "@/lib/types";

const media = (over: Partial<MessageMediaDto>): MessageMediaDto => ({
  assetId: "ma_1",
  kind: "sticker",
  mimeType: "image/webp",
  fileName: null,
  fileSize: null,
  caption: null,
  fetchStatus: "available",
  payload: null,
  ...over,
});
const html = (m: MessageMediaDto) => renderToStaticMarkup(createElement(MediaBlock, { media: m }));

describe("sticker en el hilo", () => {
  it("un sticker disponible se pinta como <img> con su texto alterno y sin marco de foto", () => {
    const out = html(media({}));
    expect(out).toContain("<img");
    expect(out).toContain('src="/api/media/ma_1"');
    expect(out).toContain('alt="Sticker"');
    expect(out).not.toContain("rounded-md");
    expect(out).toContain("max-h-36");
  });

  it("el sticker no usa el pie de foto como alt, la imagen sí", () => {
    expect(imageBlockView(media({ caption: "hola" })).alt).toBe("Sticker");
    expect(imageBlockView(media({ kind: "image", caption: " Mi foto " })).alt).toBe("Mi foto");
    expect(imageBlockView(media({ kind: "image", caption: null })).alt).toBe("Imagen");
  });

  it("sin MIME guardado todavía se intenta pintar", () => {
    expect(html(media({ mimeType: null }))).toContain("<img");
  });

  it("nunca entrega a <img> algo que no es una imagen (sería el icono de imagen rota)", () => {
    for (const mimeType of ["application/octet-stream", "text/html", "video/mp4"]) {
      const out = html(media({ mimeType }));
      expect(out).not.toContain("<img");
      expect(out).toContain("Sticker — no se puede mostrar");
    }
  });

  it("pendiente y fallido muestran un aviso en texto, no una imagen", () => {
    const pending = html(media({ fetchStatus: "pending" }));
    expect(pending).not.toContain("<img");
    expect(pending).toContain("Sticker — descargando…");
    const failed = html(media({ fetchStatus: "failed" }));
    expect(failed).not.toContain("<img");
    expect(failed).toContain("Sticker — contenido no disponible");
  });

  it("la imagen normal conserva su comportamiento", () => {
    const out = html(media({ kind: "image", mimeType: "image/jpeg", caption: "Mira" }));
    expect(out).toContain("rounded-md");
    expect(out).toContain('alt="Mira"');
    expect(html(media({ kind: "image", fetchStatus: "failed" }))).toContain("Imagen — contenido no disponible");
  });
});

describe("emojis: recorte seguro", () => {
  const family = "👨‍👩‍👧"; // 8 unidades UTF-16, un solo carácter visible
  const flag = "🇵🇪";
  const thumb = "👍🏽";
  const keycap = "1️⃣";

  it("no parte un par suplente", () => {
    const t = truncateText("ab😀cd", 3); // «ab» + la mitad de 😀 con slice
    expect(t).toBe("ab");
    expect(hasLoneSurrogate(t)).toBe(false);
    expect("ab😀cd".slice(0, 3)).not.toBe(t);
    expect(hasLoneSurrogate("ab😀cd".slice(0, 3))).toBe(true);
  });

  it("no parte emojis compuestos (familia, bandera, tono de piel, teclado)", () => {
    for (const e of [family, flag, thumb, keycap]) {
      for (let max = 1; max < e.length + 2; max++) {
        const t = truncateText(`x${e}y`, max);
        expect(hasLoneSurrogate(t)).toBe(false);
        expect([ "", "x", `x${e}`, `x${e}y` ]).toContain(t);
      }
    }
  });

  it("no toca lo que ya cabe y respeta el tope", () => {
    expect(truncateText("hola 😀", 20)).toBe("hola 😀");
    expect(truncateText("😀😀😀", 4)).toBe("😀😀");
    expect(truncateText("abc", 0)).toBe("");
    expect(truncateText("😀", 1)).toBe("");
  });

  it("los puntos suspensivos caben dentro del tope y no parten el emoji", () => {
    const t = truncateWithEllipsis(`${"a".repeat(8)}${family}`, 10);
    expect(t.length).toBeLessThanOrEqual(10);
    expect(t.endsWith("…")).toBe(true);
    expect(hasLoneSurrogate(t)).toBe(false);
    expect(truncateWithEllipsis("corto", 10)).toBe("corto");
  });
});

describe("emojis en automatizaciones", () => {
  it("una variable con emojis que pasa el tope se corta en el borde de un carácter", () => {
    const raw = `${"a".repeat(VAR_VALUE_MAX_CHARS - 1)}😀`;
    const v = sanitizeVarValue(raw) as string;
    expect(v.length).toBeLessThanOrEqual(VAR_VALUE_MAX_CHARS);
    expect(hasLoneSurrogate(v)).toBe(false);
    // Y es JSON válido para Postgres (jsonb rechaza un suplente suelto).
    expect(JSON.parse(JSON.stringify({ v })).v).toBe(v);
  });

  it("una variable corta con emojis queda intacta", () => {
    expect(sanitizeVarValue("  Sí 😀 ¡Claro! 👨‍👩‍👧 ")).toBe("Sí 😀 ¡Claro! 👨‍👩‍👧");
  });

  it("el texto del cliente que va al clasificador no se parte a la mitad de un emoji", () => {
    const text = "😀".repeat(5000);
    const msgs = buildIntentPrompt(text);
    const joined = msgs.map((m) => m.content).join("\n");
    expect(hasLoneSurrogate(joined)).toBe(false);
  });
});
