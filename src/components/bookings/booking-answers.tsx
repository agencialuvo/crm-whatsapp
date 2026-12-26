import { ClipboardList } from "lucide-react";
import type { FormAnswerItem } from "@/lib/event-form";

/**
 * Enlaces de reserva (Paso 2) — lo que el cliente respondió en el formulario del evento, tal como lo vio ese día
 * (la etiqueta es la de entonces, aunque luego se edite la pregunta). Sin respuestas no pinta nada.
 */
export function BookingAnswers({ answers, compact = false }: { answers: FormAnswerItem[]; compact?: boolean }) {
  if (answers.length === 0) return null;
  return (
    <div>
      <p className="kicker mb-1 flex items-center gap-1.5">
        <ClipboardList className="h-3.5 w-3.5" aria-hidden /> Respuestas del formulario
      </p>
      <dl className={compact ? "space-y-1 text-sm" : "space-y-2 text-sm"}>
        {answers.map((a) => (
          <div key={a.key}>
            <dt className="text-text-3">{a.label}</dt>
            <dd className="whitespace-pre-wrap break-words font-medium text-text-2">{a.display}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
