/**
 * Análisis de conversaciones — anonimización ANTES de que un texto salga hacia el proveedor de IA. PURA.
 *
 * Reemplaza por marcadores lo que identifica a una persona: correos, enlaces, teléfonos y otros números largos
 * (documentos, tarjetas), usuarios `@…`, códigos largos y los nombres que el llamador conoce (el del contacto).
 * No es una garantía contra todo nombre propio escrito a mano: por eso además el prompt le prohíbe al modelo
 * repetir datos personales y la salida se vuelve a pasar por aquí.
 */

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const URL_LARGA = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/giu;
const DOMINIO = /\b[a-z0-9-]+\.(?:com|pe|mx|co|net|org|me|io|app|ly|link|page)(?:\/[^\s<>"')]*)?/giu;
const USUARIO = /(^|[\s(])@[\p{L}\p{N}_.]{3,}/gu;
/** 7 o más dígitos, con los separadores habituales de un teléfono o un documento. */
const NUMERO_LARGO = /(?<![\p{N}])\+?\d(?:[\s().-]?\d){6,}(?![\p{N}])/gu;
/** Una ficha o token largo con letras y dígitos mezclados. */
const CODIGO = /\b(?=[A-Za-z0-9_-]{16,})(?=[A-Za-z_-]*\d)(?=[0-9_-]*[A-Za-z])[A-Za-z0-9_-]+\b/g;

function esc(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Las palabras de un nombre (≥3 letras) que hay que borrar de un texto. */
export function partesDeNombre(nombre: string | null | undefined): string[] {
  if (!nombre) return [];
  return [...new Set(nombre.split(/[\s,.;:/\\|]+/u).filter((p) => /^[\p{L}'-]{3,}$/u.test(p)))];
}

export function anonimizarTexto(texto: string, opts: { nombres?: string[] } = {}): string {
  let t = texto;
  t = t.replace(EMAIL, "[correo]");
  t = t.replace(URL_LARGA, "[enlace]");
  t = t.replace(DOMINIO, "[enlace]");
  t = t.replace(USUARIO, "$1[usuario]");
  t = t.replace(NUMERO_LARGO, "[número]");
  t = t.replace(CODIGO, "[código]");
  for (const n of opts.nombres ?? []) {
    if (n.trim().length < 3) continue;
    t = t.replace(new RegExp(`(?<![\\p{L}])${esc(n.trim())}(?![\\p{L}])`, "giu"), "[nombre]");
  }
  return t;
}
