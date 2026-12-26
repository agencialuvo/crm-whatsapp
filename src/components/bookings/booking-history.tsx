import { History } from "lucide-react";
import { labelInTz } from "@/lib/time/slots";
import type { BookingListItem } from "@/server/agenda/queries";

const ACTOR: Record<BookingListItem["changes"][number]["actor"], string> = {
  client: "el cliente",
  team: "el equipo",
  system: "el sistema",
};

function describe(c: BookingListItem["changes"][number], tz: string): string {
  const at = (iso: string | null) => (iso ? labelInTz(iso, tz) : "");
  if (c.kind === "created") return `Reservada por ${ACTOR[c.actor]} para ${at(c.toAt)}`;
  if (c.kind === "rescheduled") return `Movida por ${ACTOR[c.actor]}: de ${at(c.fromAt)} a ${at(c.toAt)}`;
  return `Cancelada por ${ACTOR[c.actor]}`;
}

/**
 * Enlaces de reserva (Paso 3) — el historial de una cita por enlace: quién la creó, la movió o la canceló y cuándo. Con un solo
 * movimiento (la creación) no aporta nada y no se pinta.
 */
export function BookingHistory({ changes, timezone }: { changes: BookingListItem["changes"]; timezone: string }) {
  if (changes.length < 2) return null;
  return (
    <div>
      <p className="kicker mb-1 flex items-center gap-1.5">
        <History className="h-3.5 w-3.5" aria-hidden /> Historial de cambios
      </p>
      <ul className="space-y-1 text-sm text-text-2">
        {changes.map((c, i) => (
          <li key={i}>
            {describe(c, timezone)} <span className="text-text-3">· {labelInTz(c.createdAt, timezone)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
