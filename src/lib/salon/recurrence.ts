import { z } from "zod";
import { monthBounds } from "@/lib/salon/break-even";

/**
 * Gastos fijos recurrentes: las reglas, puras y sin base de datos (las prueba la suite).
 *
 * Una plantilla vale de `startMonth` a `endMonth` (ambos incluidos, `AAAA-MM` del negocio); sin `endMonth` es
 * continua hasta detenerla. Cada mes vigente hasta el mes en curso se materializa como un gasto normal; los meses
 * futuros solo se PROYECTAN (para el punto de equilibrio) y nunca crean filas.
 */

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Hasta cuántos meses atrás se acepta un inicio (confirmado) y hasta cuántos adelante un fin. */
export const MAX_BACKFILL_MONTHS = 24;
export const MAX_AHEAD_MONTHS = 120;

export type RepeatMode = "none" | "until" | "forever";

/** Lo que llega del formulario: cómo se repite un gasto fijo. */
export const repeatInputSchema = z.object({
  mode: z.enum(["none", "until", "forever"]),
  /** Último mes (`AAAA-MM`), solo en «until». */
  untilMonth: z.string().regex(MONTH, "Mes no válido (AAAA-MM)").nullish(),
  /** Confirma que el mes de inicio es anterior al mes en curso (se crearán los gastos de esos meses). */
  confirmPastStart: z.boolean().nullish(),
});
export type RepeatInput = z.infer<typeof repeatInputSchema>;

/** Una repetición tal como la ve la pantalla. */
export type RecurrenceDto = {
  id: string;
  name: string;
  totalPriceCents: number;
  dayOfMonth: number;
  startMonth: string;
  endMonth: string | null;
  status: RecurrenceStatus;
  /** Cuántos meses tienen hoy su gasto (los borrados no cuentan). */
  generated: number;
  /** Hay otra repetición vigente con el mismo nombre (se crearían dos gastos iguales cada mes). */
  duplicateName: boolean;
};

/** La repetición a la que pertenecía un gasto que se acaba de borrar (para avisar si sigue creando gastos). */
export type DeletedExpenseRecurrence = {
  id: string;
  name: string;
  endMonth: string | null;
  /** Sigue creando gastos después de este mes: conviene ofrecer detenerla o eliminarla. */
  canStop: boolean;
};

export type RecurrenceRule = { startMonth: string; endMonth: string | null };

/* ------------------------------ meses ------------------------------ */

export function isMonth(v: string): boolean {
  return MONTH.test(v);
}

/** Posición absoluta de un mes (para comparar y restar). */
function monthIndex(month: string): number {
  return Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1);
}

function fromIndex(i: number): string {
  const y = Math.floor(i / 12);
  return `${y}-${String((i % 12) + 1).padStart(2, "0")}`;
}

/** Suma (o resta) meses a un `AAAA-MM`. */
export function addMonths(month: string, n: number): string {
  return fromIndex(monthIndex(month) + n);
}

/** Cuántos meses hay de `a` a `b` (positivo si `b` es posterior). */
export function monthsBetween(a: string, b: string): number {
  return monthIndex(b) - monthIndex(a);
}

/** Todos los meses de `from` a `to`, ambos incluidos; vacío si `from > to`. */
export function monthsInRange(from: string, to: string): string[] {
  const n = monthsBetween(from, to);
  return n < 0 ? [] : Array.from({ length: n + 1 }, (_, i) => addMonths(from, i));
}

/** El día del mes de la plantilla dentro de un mes: el 31 en un mes de 30 días cae el 30. */
export function dateInMonth(month: string, dayOfMonth: number): string {
  const { from, days } = monthBounds(`${month}-01`);
  return `${from.slice(0, 8)}${String(Math.min(Math.max(dayOfMonth, 1), days)).padStart(2, "0")}`;
}

/* ------------------------------ vigencia ------------------------------ */

/** ¿La plantilla rige en ese mes? */
export function isActiveInMonth(rule: RecurrenceRule, month: string): boolean {
  return month >= rule.startMonth && (rule.endMonth === null || month <= rule.endMonth);
}

/**
 * Estado de una plantilla frente al mes en curso. «ending» = este es su ÚLTIMO mes (ya se creó el gasto de hoy y desde
 * el mes siguiente no se crean más): detenerla ya no tendría efecto.
 */
export type RecurrenceStatus = "upcoming" | "active" | "ending" | "ended";

export function recurrenceStatus(rule: RecurrenceRule, currentMonth: string): RecurrenceStatus {
  if (currentMonth < rule.startMonth) return "upcoming";
  if (rule.endMonth !== null && rule.endMonth < currentMonth) return "ended";
  if (rule.endMonth !== null && rule.endMonth === currentMonth) return "ending";
  return "active";
}

/** ¿Detenerla todavía tiene efecto? Solo si seguiría creando gastos después del mes en curso (o aún no empezó). */
export function canStopRecurrence(rule: RecurrenceRule, currentMonth: string): boolean {
  return rule.endMonth === null || rule.endMonth > currentMonth;
}

/**
 * Llave de comparación de un nombre: sin espacios sobrantes ni mayúsculas. Es la misma que usan las sugerencias de
 * gastos, para que «Alquiler», «alquiler » y «ALQUILER» sean el mismo gasto.
 */
export function nameKey(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * ¿Una plantilla existente choca con una repetición NUEVA que empieza en `newStartMonth`? Choca si seguiría vigente
 * cuando la nueva empieza (continua, o con fin en ese mes o después): habría dos gastos del mismo nombre ese mes.
 */
export function conflictsWithNewRecurrence(existing: { endMonth: string | null }, newStartMonth: string): boolean {
  return existing.endMonth === null || existing.endMonth >= newStartMonth;
}

/**
 * Los meses que hay que materializar: de su inicio hasta el mes en curso (o su fin, si es antes) que aún no
 * tienen su registro. Nunca incluye meses futuros.
 */
export function dueMonths(rule: RecurrenceRule, currentMonth: string, generated: ReadonlySet<string>): string[] {
  const last = rule.endMonth !== null && rule.endMonth < currentMonth ? rule.endMonth : currentMonth;
  return monthsInRange(rule.startMonth, last).filter((m) => !generated.has(m));
}

/**
 * Qué pasa al detener: sin empezar aún se elimina (no generó nada); ya terminada no hay nada que hacer; si no, el
 * fin pasa a ser el mes en curso (el mes en curso ya se generó y los anteriores no se tocan).
 */
export function stopPlan(
  rule: RecurrenceRule,
  currentMonth: string
): { action: "delete" } | { action: "noop" } | { action: "end"; endMonth: string } {
  if (rule.startMonth > currentMonth) return { action: "delete" };
  if (rule.endMonth !== null && rule.endMonth <= currentMonth) return { action: "noop" };
  return { action: "end", endMonth: currentMonth };
}

/**
 * Valida cómo empieza y termina una repetición nueva. Devuelve el `endMonth` de la plantilla (`null` = continua) o
 * el motivo por el que no vale. `startMonth` es el mes de la fecha del gasto.
 */
export function resolveRepeat(
  repeat: RepeatInput,
  startMonth: string,
  currentMonth: string
):
  | { ok: true; endMonth: string | null }
  | { ok: false; code: "past_start" | "too_old" | "bad_until" | "too_far"; message: string } {
  const endMonth = repeat.mode === "until" ? (repeat.untilMonth ?? null) : null;
  if (repeat.mode === "until") {
    if (!endMonth) return { ok: false, code: "bad_until", message: "Elige hasta qué mes se repite." };
    if (endMonth < startMonth) {
      return { ok: false, code: "bad_until", message: "El último mes no puede ser anterior al mes del gasto." };
    }
    if (monthsBetween(currentMonth, endMonth) > MAX_AHEAD_MONTHS) {
      return { ok: false, code: "too_far", message: `El último mes no puede estar a más de ${MAX_AHEAD_MONTHS} meses.` };
    }
  }
  if (startMonth < currentMonth) {
    if (monthsBetween(startMonth, currentMonth) > MAX_BACKFILL_MONTHS) {
      return { ok: false, code: "too_old", message: `El gasto empieza hace más de ${MAX_BACKFILL_MONTHS} meses: elige una fecha más reciente.` };
    }
    if (!repeat.confirmPastStart) {
      return {
        ok: false,
        code: "past_start",
        message: "El gasto es de un mes anterior: al repetirlo se crearán los gastos de los meses siguientes hasta hoy. Confirma para continuar.",
      };
    }
  }
  return { ok: true, endMonth };
}

/* ------------------------------ proyección ------------------------------ */

export type ProjectedRule = RecurrenceRule & {
  id: string;
  name: string;
  totalPriceCents: number;
  dayOfMonth: number;
};

/**
 * Lo que aportan las plantillas vigentes a un mes SIN crear filas (para el punto de equilibrio de un mes futuro).
 * Cada una con la fecha que tendría. Solo plantillas que rigen en ese mes.
 */
export function projectMonth(
  rules: readonly ProjectedRule[],
  month: string
): { id: string; name: string; amountCents: number; date: string }[] {
  return rules
    .filter((r) => isActiveInMonth(r, month))
    .map((r) => ({ id: r.id, name: r.name, amountCents: r.totalPriceCents, date: dateInMonth(month, r.dayOfMonth) }));
}
