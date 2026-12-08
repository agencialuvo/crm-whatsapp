/**
 * Presentación de los horarios que el agente le ofrece al cliente. PURA (sin base ni reloj): sirve a cualquier rubro.
 *
 * Reglas:
 *  - Un día = una línea: la fecha larga no se repite en cada horario («• mañana martes 8 de diciembre: 9:00 a. m.,
 *    10:30 a. m. y 4:00 p. m.»). Las horas ya vienen en 12 h (`format12h`).
 *  - La lista la arma SIEMPRE el sistema con horarios reales. Si el modelo ya escribió horarios en su frase de
 *    apertura (en viñetas o corridos), se quitan: nunca se muestra la misma lista dos veces.
 */

export type HorarioOfrecido = {
  /** Día (YYYY-MM-DD) en la zona del negocio. */
  dayIso: string;
  /** El día en palabras: «hoy viernes 7 de agosto». */
  dayLabel: string;
  /** Solo la hora, en 12 h. */
  time: string;
};

/** «a», «a y b», «a, b y c». */
export function unirConY(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} y ${items[items.length - 1]}`;
}

/** Una viñeta por día, con sus horas juntas. Conserva el orden de llegada. */
export function armarListaHorarios(slots: HorarioOfrecido[]): string {
  const porDia = new Map<string, { label: string; horas: string[] }>();
  for (const s of slots) {
    const dia = porDia.get(s.dayIso);
    if (dia) dia.horas.push(s.time);
    else porDia.set(s.dayIso, { label: s.dayLabel, horas: [s.time] });
  }
  return [...porDia.values()].map((d) => `• ${d.label}: ${unirConY(d.horas)}`).join("\n");
}

/** Una hora escrita: «10:30», «4 p. m.», «4:00 pm», «16:00 h». */
const HORA = /\b\d{1,2}\s*[:.]\s*\d{2}\b|\b\d{1,2}\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)(?![a-záéíóúñ])/gi;
const VINETA = /^\s*(?:[•·▪◦\-*–—]|\d+[.)])\s+/;

function cuentaHoras(texto: string): number {
  return texto.match(HORA)?.length ?? 0;
}

/**
 * La frase de apertura del modelo sin la lista de horarios que él mismo escribió. Quita las viñetas que traen una
 * hora; si lo que queda sigue enumerando horas en prosa (dos o más), se descarta y vale `porDefecto`.
 */
export function limpiarIntroOferta(intro: string | null | undefined, porDefecto: string): string {
  const texto = (intro ?? "").replace(/\r\n?/g, "\n").trim();
  if (!texto) return porDefecto;
  const lineas = texto
    .split("\n")
    .filter((l) => !(VINETA.test(l) && cuentaHoras(l) > 0))
    .map((l) => l.trimEnd());
  const resto = lineas.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!resto) return porDefecto;
  if (cuentaHoras(resto) >= 2) return porDefecto;
  return resto;
}

/** El mensaje completo: apertura + lista agrupada por día. */
export function redactarOferta(input: {
  intro: string | null | undefined;
  slots: HorarioOfrecido[];
  porDefecto?: string;
}): string {
  const intro = limpiarIntroOferta(input.intro, input.porDefecto ?? "Tengo estos horarios disponibles:");
  return `${intro}\n${armarListaHorarios(input.slots)}`;
}
