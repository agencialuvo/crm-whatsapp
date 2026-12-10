/**
 * Recorte de texto que NO parte un emoji.
 *
 * `slice(0, n)` cuenta unidades UTF-16: un emoji como 😀 ocupa 2 y uno compuesto (👨‍👩‍👧, 🇵🇪, 👍🏽, 1️⃣) hasta 11, así que un
 * corte por posición puede dejar una mitad suelta («surrogate» huérfano). Ese carácter no es UTF-8 válido: Postgres
 * rechaza el JSON (`jsonb`) y los proveedores lo devuelven como «???». Aquí se corta siempre en el borde de un
 * grafema (lo que el usuario ve como UN carácter). La unidad de `max` sigue siendo la de `String.length`, la misma
 * con la que el resto del sistema valida los topes.
 */
const segmenter: Intl.Segmenter | null =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/** Corta `text` a lo sumo en `max` unidades, sin partir ningún carácter visible ni dejar medio par suelto. */
export function truncateText(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  let out = "";
  if (segmenter) {
    for (const { segment } of segmenter.segment(text)) {
      if (out.length + segment.length > max) break;
      out += segment;
    }
    return out;
  }
  // Sin Intl.Segmenter: al menos por puntos de código (nunca un par partido).
  for (const ch of text) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out;
}

/** Igual que `truncateText`, y si recortó añade «…» dentro del tope. */
export function truncateWithEllipsis(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${truncateText(text, Math.max(0, max - 1))}…`;
}

/** ¿Hay una mitad de par suelta (texto que ya vino partido)? */
export function hasLoneSurrogate(text: string): boolean {
  return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}
