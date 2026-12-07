import { addDaysISO } from "@/lib/time/slots";

/** Un rango de días del negocio, inclusivo (el mismo `Range` del selector de fechas). */
type Range = { from: string; to: string };

/**
 * Atajos de fechas del módulo SALON (Panel y Clientes). Todo sobre el «hoy» del NEGOCIO, que llega resuelto
 * del servidor: solo fechas de calendario, sin pasar por la zona del navegador.
 */

/** Último día del mes de un día AAAA-MM-DD (sin pasar por la zona del navegador). */
export function endOfMonth(day: string): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)); // 1-12
  const nextFirst = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return addDaysISO(nextFirst, -1);
}

/**
 * Atajos del Panel: hoy, ayer (con `yesterday`, solo el Panel), la semana (de lunes a hoy), el mes y el mes pasado. Las fechas sueltas están en el selector.
 * Por defecto «Este mes» es el mes COMPLETO (del 1 al último día), igual que «Este mes» en Gastos: así la «Ganancia neta»
 * incluye los gastos fechados más adelante en el mes y coincide con la de Gastos (Clientes lo usa así).
 * Con `monthToDate` (el Panel) «Este mes» va del día 1 HASTA HOY —sin días que aún no pasan— y aparece «Mes completo»
 * con el mes entero.
 */
export function dashboardPresets(
  today: string,
  options: { yesterday?: boolean; monthToDate?: boolean } = {}
): { label: string; range: Range }[] {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = domingo
  const monday = addDaysISO(today, -((weekday + 6) % 7));
  const monthStart = `${today.slice(0, 8)}01`;
  const lastMonthEnd = addDaysISO(monthStart, -1);
  const yesterday = addDaysISO(today, -1);
  return [
    { label: "Hoy", range: { from: today, to: today } },
    // «Ayer» = el día anterior al «hoy» del NEGOCIO, de principio a fin (desde y hasta ese mismo día).
    ...(options.yesterday ? [{ label: "Ayer", range: { from: yesterday, to: yesterday } }] : []),
    { label: "Esta semana", range: { from: monday, to: today } },
    options.monthToDate
      ? { label: "Este mes", range: { from: monthStart, to: today } }
      : { label: "Este mes", range: { from: monthStart, to: endOfMonth(today) } },
    ...(options.monthToDate ? [{ label: "Mes completo", range: { from: monthStart, to: endOfMonth(today) } }] : []),
    { label: "Mes pasado", range: { from: `${lastMonthEnd.slice(0, 8)}01`, to: lastMonthEnd } },
  ];
}
