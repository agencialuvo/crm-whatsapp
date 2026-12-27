/**
 * Cuerpo JSON con tope, para las rutas que cualquiera puede llamar sin sesión. `req.json()` junta en memoria
 * lo que llegue y, sin un proxy propio delante (p. ej. Render), nada lo limita.
 */
export const PUBLIC_BODY_LIMIT = 64 * 1024;

export type LimitedJson = { ok: true; data: unknown } | { ok: false; reason: "too_large" | "invalid" };

export async function readJsonLimited(req: Request, maxBytes: number): Promise<LimitedJson> {
  if (Number(req.headers.get("content-length") ?? "0") > maxBytes) return { ok: false, reason: "too_large" };
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const reader = req.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
    return { ok: true, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}
