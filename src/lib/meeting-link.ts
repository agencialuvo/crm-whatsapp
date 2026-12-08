/**
 * El enlace de una reunión virtual, validado. PURA: la usan el guardado de Ajustes → Agenda, la entrega del
 * conector y el texto que se le manda al cliente, para que nunca se presente como «Enlace:» algo que no lo es
 * (un correo, un teléfono, un texto suelto o una dirección con usuario y contraseña).
 *
 * Solo vale una dirección web http(s) con un dominio de verdad, sin credenciales ni espacios.
 */
export function parseMeetingLink(raw: string | null | undefined): string | null {
  const texto = (raw ?? "").trim();
  if (!texto || texto.length > 2048 || /\s/.test(texto)) return null;
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host.startsWith(".") || host.endsWith(".")) return null;
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  return texto;
}

/** Quita del texto las líneas «Enlace: …» (las escribe el modelo; el sistema agrega la suya solo si existe). */
export function quitarLineasDeEnlace(texto: string): string {
  return texto
    .split(/\r?\n/)
    .filter((l) => !/^\s*(?:🔗\s*)?enlace(?:\s+de\s+(?:la\s+)?reuni[oó]n)?\s*:/i.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
