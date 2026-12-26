import { addDaysISO } from "@/lib/time/slots";

/** Franjas del día para la ventana de reserva: Mañana (antes de las 12), Tarde (12 a 18) y Noche (desde las 18). */
export type DayPart = "morning" | "afternoon" | "evening";
export const DAY_PARTS: readonly { id: DayPart; label: string }[] = [
  { id: "morning", label: "Mañana" },
  { id: "afternoon", label: "Tarde" },
  { id: "evening", label: "Noche" },
];

/** Minutos desde medianoche de una hora ya formateada en 12 h («10:30 a. m.», «2:05 p.m.»); `null` si no se entiende. */
export function minutesOf12h(time: string): number | null {
  const m = /(\d{1,2}):(\d{2})\s*([ap])/i.exec(time);
  if (!m) return null;
  const h = Number(m[1]) % 12 + (m[3]!.toLowerCase() === "p" ? 12 : 0);
  return h * 60 + Number(m[2]);
}

/** A qué franja pertenece una hora en 12 h; si no se entiende, «Mañana». */
export function dayPart(time: string): DayPart {
  const mins = minutesOf12h(time);
  if (mins === null || mins < 12 * 60) return "morning";
  return mins < 18 * 60 ? "afternoon" : "evening";
}

/** La hora de fin («11:00 a. m.») de una cita que empieza a `time` y dura `minutes`. */
export function endTimeLabel(time: string, minutes: number): string {
  const start = minutesOf12h(time);
  if (start === null) return "";
  const end = (start + minutes) % (24 * 60);
  const h24 = Math.floor(end / 60);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(end % 60).padStart(2, "0")} ${h24 < 12 ? "a. m." : "p. m."}`;
}

/** Los 7 días de la franja desde `start`, sin pasar del último día reservable. */
export function stripDays(start: string, today: string, lastDay: string): string[] {
  const first = start < today ? today : start;
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = addDaysISO(first, i);
    if (d > lastDay) break;
    out.push(d);
  }
  return out;
}
