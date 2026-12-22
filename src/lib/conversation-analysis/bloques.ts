/**
 * Análisis de conversaciones (Paso 4) — cómo una propuesta de preguntas, objeciones o contexto entra en las
 * instrucciones del agente, y cómo se vigila lo que un borrador de instrucciones podría colar. PURO.
 *
 * Una propuesta estructurada se aplica como un BLOQUE con título fijo dentro de `agent_profile.instructions`:
 * si el bloque ya existe se reemplaza (solo ese bloque), si no se agrega al final. Nada más del texto se toca.
 */

export const TIPOS_BLOQUE = ["calificacion", "objeciones", "contexto"] as const;
export type TipoBloque = (typeof TIPOS_BLOQUE)[number];

export const TITULO_BLOQUE: Record<TipoBloque, string> = {
  calificacion: "## Preguntas de calificación",
  objeciones: "## Manejo de objeciones",
  contexto: "## Contexto de la conversación",
};

/** Tope de `agent_profile.instructions` (el mismo de `PATCH /api/agent/profile`). */
export const MAX_INSTRUCCIONES_PERFIL = 8000;

export function esTipoBloque(kind: string): kind is TipoBloque {
  return (TIPOS_BLOQUE as readonly string[]).includes(kind);
}

export function renderCalificacion(preguntas: string[]): string {
  return preguntas.map((p, i) => `${i + 1}. ${p}`).join("\n");
}

export function renderObjeciones(items: { objecion: string; respuesta: string }[]): string {
  return items.map((o) => `- Si el cliente dice «${o.objecion}»: ${o.respuesta}`).join("\n");
}

export function renderContexto(recordar: string[], noRepreguntar: string[]): string {
  const partes: string[] = [];
  if (recordar.length) partes.push(["Recuerda durante toda la conversación:", ...recordar.map((r) => `- ${r}`)].join("\n"));
  if (noRepreguntar.length) partes.push(["No vuelvas a preguntar lo que el cliente ya dijo:", ...noRepreguntar.map((r) => `- ${r}`)].join("\n"));
  return partes.join("\n\n");
}

/**
 * Pone `cuerpo` bajo `titulo` dentro de `instrucciones`. Un bloque existente (desde su título hasta el siguiente
 * título «## » o el final) se reemplaza; si no hay, se agrega al final. El resto del texto queda intacto.
 */
export function mezclarBloque(instrucciones: string | null, titulo: string, cuerpo: string): string {
  const actual = instrucciones ?? "";
  const bloque = `${titulo}\n${cuerpo.trim()}`;
  const lineas = actual.split("\n");
  const ini = lineas.findIndex((l) => l.trim() === titulo);
  if (ini === -1) return actual.trim() ? `${actual.replace(/\s+$/, "")}\n\n${bloque}` : bloque;
  let fin = lineas.length;
  for (let i = ini + 1; i < lineas.length; i++) {
    if (/^## /.test(lineas[i]!)) {
      fin = i;
      break;
    }
  }
  const antes = lineas.slice(0, ini).join("\n").replace(/\s+$/, "");
  const despues = lineas.slice(fin).join("\n").replace(/^\s+/, "");
  return [antes, bloque, despues].filter((x) => x.length > 0).join("\n\n");
}

/**
 * Cómo queda el campo del perfil si se aplica `texto`: los bloques se mezclan en las instrucciones; el resto
 * (tono, saludo, instrucciones) reemplaza el valor. La usan el servidor al aplicar y el panel para la vista previa.
 */
export function valorNuevoDe(kind: string, actual: string | null, texto: string): string {
  return esTipoBloque(kind) ? mezclarBloque(actual, TITULO_BLOQUE[kind], texto) : texto;
}

const RE_DATOS = [/[\w.+-]+@[\w-]+\.[\w.-]+/g, /https?:\/\/\S+|www\.\S+/gi, /\+?\d[\d\s().-]{6,}\d/g];

/**
 * ¿`texto` trae correos, enlaces o números largos que `base` (lo que el negocio ya tiene escrito) no tenía? Un borrador
 * de instrucciones puede conservar el teléfono o el enlace del negocio, pero no introducir datos nuevos.
 */
export function traeDatosNuevos(texto: string, base: string | null): boolean {
  const ref = base ?? "";
  for (const re of RE_DATOS) {
    for (const m of texto.matchAll(re)) if (!ref.includes(m[0].trim())) return true;
  }
  return false;
}

export type LineaDiff = { tipo: "igual" | "quitada" | "agregada"; texto: string };

/** Diferencia por líneas entre el texto actual y el propuesto (LCS; los textos son de ≤ 8000 caracteres). */
export function compararTextos(actual: string | null, propuesto: string): LineaDiff[] {
  const a = actual ? actual.split("\n") : [];
  const b = propuesto ? propuesto.split("\n") : [];
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: LineaDiff[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ tipo: "igual", texto: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ tipo: "quitada", texto: a[i++]! });
    else out.push({ tipo: "agregada", texto: b[j++]! });
  }
  while (i < n) out.push({ tipo: "quitada", texto: a[i++]! });
  while (j < m) out.push({ tipo: "agregada", texto: b[j++]! });
  return out;
}
