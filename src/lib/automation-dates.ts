import { addDaysISO } from "@/lib/time/slots";

/**
 * Variables de fecha dinámicas de las automatizaciones (`{{hoy}}`, `{{fin_de_mes}}`, `{{fecha_mas_N}}`).
 *
 * PURAS: reciben «hoy» ya calculado en la zona del negocio (`todayInTz`), así que el resultado es determinista y no
 * depende del reloj ni de la zona del servidor. Sin `today` (quien llama no lo conoce) las variables salen vacías,
 * como cualquier otra variable sin dato: la validación de «listo para encender» las ve y lo avisa.
 */

/** Lo que `renderVars` necesita para resolver las fechas: el día de hoy (`AAAA-MM-DD`) en la zona del negocio. */
export type DateVarsContext = { today: string };

/** Tope de `{{fecha_mas_N}}`: 10 años; más allá casi seguro es un error de escritura. */
export const DATE_PLUS_MAX_DAYS = 3650;

const MONTHS_ES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseISO(iso: string): { year: number; month: number; day: number } | null {
  const m = ISO_DAY.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Rechaza «2026-02-31»: la fecha debe existir en el calendario.
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return { year, month, day };
}

/** Último día del mes de una fecha ISO (respeta años bisiestos), o `null` si la fecha no es válida. */
export function endOfMonthISO(iso: string): string | null {
  const p = parseISO(iso);
  if (!p) return null;
  const last = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}

/**
 * «9 de diciembre». Si el año es otro que el de `today`, lo añade («9 de enero de 2027») para que un plazo que cruza
 * el fin de año no se lea ambiguo.
 */
export function formatDateEs(iso: string, today: string): string {
  const p = parseISO(iso);
  if (!p) return "";
  const base = `${p.day} de ${MONTHS_ES[p.month - 1]}`;
  const t = parseISO(today);
  return t && t.year !== p.year ? `${base} de ${p.year}` : base;
}

/** `fecha_mas_7` → 7 (entero ≥ 0 y ≤ `DATE_PLUS_MAX_DAYS`); cualquier otra cosa → `null`. */
export function parseDatePlus(key: string): number | null {
  const m = /^fecha_mas_(\d{1,4})$/.exec(key);
  if (!m) return null;
  const n = Number(m[1]);
  return n <= DATE_PLUS_MAX_DAYS ? n : null;
}

/** `hoy_iso` / `fecha_mas_7_iso` → la variable base sin el sufijo, y si pidió el formato ISO (`AAAA-MM-DD`, comparable). */
function splitIsoSuffix(key: string): { base: string; iso: boolean } {
  return key.endsWith("_iso") ? { base: key.slice(0, -4), iso: true } : { base: key, iso: false };
}

/** ¿`key` (en minúsculas) es una variable de fecha dinámica? Con `_iso` da la fecha como `AAAA-MM-DD` (para comparar). */
export function isDateVarKey(key: string): boolean {
  const { base } = splitIsoSuffix(key);
  return base === "hoy" || base === "fin_de_mes" || parseDatePlus(base) !== null;
}

/** ¿Es una fecha `AAAA-MM-DD` que existe en el calendario? */
export function isValidISODate(iso: string): boolean {
  return parseISO(iso) !== null;
}

/**
 * El valor de una variable de fecha, o `null` si `key` no lo es. Devuelve `""` si es de fecha pero no se puede
 * calcular (sin `today`, fecha inválida, N fuera de rango).
 */
export function resolveDateVar(key: string, dates: DateVarsContext | null | undefined): string | null {
  if (!isDateVarKey(key)) return null;
  const today = dates?.today;
  if (!today || !parseISO(today)) return "";
  const { base, iso } = splitIsoSuffix(key);
  const show = (day: string) => (iso ? day : formatDateEs(day, today));
  if (base === "hoy") return show(today);
  if (base === "fin_de_mes") {
    const end = endOfMonthISO(today);
    return end ? show(end) : "";
  }
  const n = parseDatePlus(base);
  if (n === null) return "";
  return show(addDaysISO(today, n));
}

/** Margen opcional de la vigencia de un cumpleaños: desde ese día del mes de cumpleaños, el plazo se alarga unos días. */
export type BirthdayGrace = { graceFromDay?: number | null; graceDays?: number | null };

/**
 * Hasta qué día vale el beneficio de quien cumple años el `birthdayISO` (`AAAA-MM-DD`): el ÚLTIMO día del MES DEL
 * CUMPLEAÑOS (no el del mes en que sale el aviso; avisar el 30 de diciembre a quien cumple el 1 de enero da el 31 de
 * enero). Con margen (`graceFromDay` y `graceDays` a la vez), un cumpleaños de ese día en adelante suma `graceDays`
 * al cierre («desde el 25: +7 días»). Sin los dos, el corte es el fin de mes. `null` si la fecha no es válida.
 */
export function birthdayValidUntilISO(birthdayISO: string, grace?: BirthdayGrace | null): string | null {
  const p = parseISO(birthdayISO);
  const end = endOfMonthISO(birthdayISO);
  if (!p || !end) return null;
  const from = grace?.graceFromDay;
  const days = grace?.graceDays;
  const on = Number.isInteger(from) && Number.isInteger(days) && from! >= 1 && from! <= 31 && days! >= 1 && days! <= 30;
  return on && p.day >= from! ? addDaysISO(end, days!) : end;
}

/**
 * El mes (`AAAA-MM`) y el año con que se mira «ya aprovechó el descuento de cumpleaños». Un saludo sale días ANTES del
 * cumpleaños, así que en una ejecución de saludo (`birthdayOn`) vale el mes y el año de ESE cumpleaños; sin él, los de
 * `today`. Con los de `today`, avisar el 30 de dic. a quien cumple el 1 de ene. miraría el año que se acaba y
 * descartaría a quien usó el descuento en su cumpleaños anterior.
 */
export function birthdayBenefitReference(today: string, birthdayOn?: string | null): { month: string; year: number } {
  const ref = birthdayOn && isValidISODate(birthdayOn) ? birthdayOn : today;
  return { month: ref.slice(0, 7), year: Number(ref.slice(0, 4)) };
}

/** Las variables de fecha disponibles, para mostrarlas en el editor y en la documentación. */
export const DATE_VARIABLES = [
  { key: "{{hoy}}", label: "La fecha de hoy («9 de diciembre»)" },
  { key: "{{fin_de_mes}}", label: "El último día de este mes («31 de diciembre»)" },
  { key: "{{fecha_mas_7}}", label: "La fecha de hoy + N días («16 de diciembre»); cambia el 7 por los días que quieras" },
  { key: "{{fecha_mas_7_iso}}", label: "Igual, como 2026-12-16: para guardarla con «Establecer variable» y compararla en una condición" },
] as const;
