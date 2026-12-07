import type { BreakEvenDto, BreakEvenProgress } from "@/lib/salon/break-even";

/**
 * Panel — cómo se LEE el estado del Punto de equilibrio. Pura; no cambia ninguna cuenta (`computeBreakEven` sigue
 * siendo la fuente): solo decide la etiqueta y el avance del MES cuando el rango es un tramo.
 *
 * Con el mes entero (o un rango que no empieza el día 1) la etiqueta es la de siempre. Con un tramo que
 * arranca el día 1 y NO cubre el mes, «Alcanzado» frente a la meta prorrateada del tramo no puede sonar a «el mes
 * ya está cubierto»: se dice «Buen ritmo al DD/MM», y se muestra cuánto va del mes y cuánto falta.
 */

export type BreakEvenReading = {
  /** La etiqueta principal. */
  label: string;
  progress: BreakEvenProgress;
  /** Avance del MES (ingresos desde el día 1 ÷ punto de equilibrio mensual); `null` si el rango no parte del día 1. */
  monthPercent: number | null;
  /** Lo que falta para el equilibrio del mes (0 si ya se cubrió); `null` si no se puede saber. */
  monthRemainingCents: number | null;
  /** El tramo va bien frente a su meta prorrateada, pero el mes aún no está cubierto. */
  paceOnly: boolean;
};

const LABELS: Record<BreakEvenProgress, string> = { reached: "Alcanzado", on_track: "En camino", below: "Por debajo" };

const shortDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

export function readBreakEven(d: BreakEvenDto, range: { from: string; to: string }): BreakEvenReading | null {
  if (!d.progress) return null;
  const startsMonth = range.from === `${d.month}-01`;
  const monthly = d.monthlyBreakEvenCents;
  // Los ingresos del rango son los del mes solo si arranca el día 1 (y no sale del mes: el mes lo fija el último día).
  const monthKnown = startsMonth && monthly !== null && monthly > 0 && range.from.slice(0, 7) === range.to.slice(0, 7);
  const monthPercent = monthKnown ? Math.round((d.revenueCents / monthly) * 100) : null;
  const monthRemainingCents = monthKnown ? Math.max(0, monthly - d.revenueCents) : null;

  if (d.coversWholeMonth) {
    return { label: LABELS[d.progress], progress: d.progress, monthPercent, monthRemainingCents, paceOnly: false };
  }
  if (monthKnown && monthRemainingCents === 0) {
    // El tramo ya cubrió el equilibrio de TODO el mes.
    return { label: "Alcanzado", progress: "reached", monthPercent, monthRemainingCents, paceOnly: false };
  }
  if (d.progress === "reached") {
    return {
      label: startsMonth ? `Buen ritmo al ${shortDay(range.to)}` : "Meta del tramo cumplida",
      progress: "reached",
      monthPercent,
      monthRemainingCents,
      paceOnly: true,
    };
  }
  return { label: LABELS[d.progress], progress: d.progress, monthPercent, monthRemainingCents, paceOnly: false };
}
