"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AGENT_PACING_LIMITS,
  agentPacingSchema,
  msToSeconds,
  secondsToMs,
  type AgentPacing,
  type AgentPacingInput,
} from "@/lib/agent/pacing";
import { cn } from "@/lib/utils";

/** Lo guardado: `null` = usa el valor por defecto. */
export type StoredPacing = {
  replyCoalesceMs: number | null;
  replyPartPauseMs: number | null;
  typingIndicator: boolean | null;
};

type TypingChoice = "default" | "on" | "off";

/** «1,5» o «1.5» → 1.5; vacío o texto → NaN. */
function parseSeconds(text: string): number {
  const t = text.trim().replace(",", ".");
  return t === "" ? Number.NaN : Number(t);
}

/** 1.5 → «1,5»; 6 → «6». */
function formatSeconds(seconds: number): string {
  return String(seconds).replace(".", ",");
}

const MAX_COALESCE_S = AGENT_PACING_LIMITS.replyCoalesceMs.max / 1000;
const MAX_PAUSE_S = AGENT_PACING_LIMITS.replyPartPauseMs.max / 1000;

/**
 * «Ritmo de respuesta» del agente: cuánto espera a que el cliente termine de escribir, la pausa entre los mensajes de
 * una respuesta partida y si muestra «escribiendo…». Cada valor puede quedar «por defecto» (`null`: el del entorno).
 * Guarda SOLO estos tres campos, con su propio botón.
 */
export function PacingCard({
  pacing,
  defaults,
  canEdit,
  onSave,
}: {
  pacing: StoredPacing;
  /** Lo que vale por defecto hoy (del entorno); `null` si no se pudo leer. */
  defaults: AgentPacing | null;
  canEdit: boolean;
  onSave: (patch: AgentPacingInput) => Promise<boolean>;
}) {
  const [coalesceDefault, setCoalesceDefault] = useState(pacing.replyCoalesceMs === null);
  const [coalesce, setCoalesce] = useState("");
  const [pauseDefault, setPauseDefault] = useState(pacing.replyPartPauseMs === null);
  const [pause, setPause] = useState("");
  const [typing, setTyping] = useState<TypingChoice>("default");
  const [errors, setErrors] = useState<{ coalesce?: string; pause?: string }>({});
  const [saving, setSaving] = useState(false);

  // Lo guardado manda cada vez que la pantalla lo vuelve a leer (tras guardar o ante un error).
  useEffect(() => {
    const defCoalesce = defaults?.coalesceMs ?? 6000;
    const defPause = defaults?.partPauseMs ?? 0;
    setCoalesceDefault(pacing.replyCoalesceMs === null);
    setCoalesce(formatSeconds(msToSeconds(pacing.replyCoalesceMs ?? defCoalesce)));
    setPauseDefault(pacing.replyPartPauseMs === null);
    setPause(formatSeconds(msToSeconds(pacing.replyPartPauseMs ?? defPause)));
    setTyping(pacing.typingIndicator === null ? "default" : pacing.typingIndicator ? "on" : "off");
    setErrors({});
  }, [pacing, defaults]);

  const defCoalesceLabel = defaults ? `${formatSeconds(msToSeconds(defaults.coalesceMs))} s` : "el del servidor";
  const defPauseLabel = defaults ? `${formatSeconds(msToSeconds(defaults.partPauseMs))} s` : "el del servidor";
  const defTypingLabel = defaults ? (defaults.typingIndicator ? "encendido" : "apagado") : "según el servidor";
  const disabled = !canEdit || saving;

  async function guardar() {
    const patch: AgentPacingInput = {
      replyCoalesceMs: coalesceDefault ? null : secondsToMs(parseSeconds(coalesce)),
      replyPartPauseMs: pauseDefault ? null : secondsToMs(parseSeconds(pause)),
      typingIndicator: typing === "default" ? null : typing === "on",
    };
    const nuevos: typeof errors = {};
    if (!coalesceDefault && !(Number.isFinite(patch.replyCoalesceMs) && agentPacingSchema.shape.replyCoalesceMs.safeParse(patch.replyCoalesceMs).success)) {
      nuevos.coalesce = `Escribe un número de segundos entre 0 y ${MAX_COALESCE_S}.`;
    }
    if (!pauseDefault && !(Number.isFinite(patch.replyPartPauseMs) && agentPacingSchema.shape.replyPartPauseMs.safeParse(patch.replyPartPauseMs).success)) {
      nuevos.pause = `Escribe un número de segundos entre 0 y ${MAX_PAUSE_S}.`;
    }
    setErrors(nuevos);
    if (nuevos.coalesce || nuevos.pause) return;
    setSaving(true);
    await onSave(patch);
    setSaving(false);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Ritmo de respuesta</CardTitle>
        <CardDescription>
          Cuánto espera el agente antes de contestar y cómo reparte sus mensajes, para que la conversación se sienta
          natural.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <SecondsField
          id="pacing-coalesce"
          label="Espera antes de responder"
          hint={`Si el cliente escribe varios mensajes seguidos, el agente espera este tiempo desde el último y responde a todos juntos. Entre 0 y ${MAX_COALESCE_S} segundos.`}
          value={coalesce}
          onChange={setCoalesce}
          useDefault={coalesceDefault}
          onUseDefault={setCoalesceDefault}
          defaultLabel={defCoalesceLabel}
          max={MAX_COALESCE_S}
          disabled={disabled}
          error={errors.coalesce}
        />
        <SecondsField
          id="pacing-pause"
          label="Pausa entre mensajes"
          hint={`Cuando una respuesta sale en varios mensajes (o con fotos), la pausa entre uno y otro. Nunca antes del primero. Entre 0 y ${MAX_PAUSE_S} segundos.`}
          value={pause}
          onChange={setPause}
          useDefault={pauseDefault}
          onUseDefault={setPauseDefault}
          defaultLabel={defPauseLabel}
          max={MAX_PAUSE_S}
          disabled={disabled}
          error={errors.pause}
        />

        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">Mostrar «escribiendo…»</legend>
          <div role="radiogroup" aria-label="Mostrar escribiendo" className="grid grid-cols-3 gap-2">
            {(
              [
                ["default", `Por defecto (${defTypingLabel})`],
                ["on", "Encendido"],
                ["off", "Apagado"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={typing === value}
                disabled={disabled}
                onClick={() => setTyping(value)}
                className={cn(
                  "rounded-md border px-2 py-2 text-xs font-medium transition-colors sm:text-sm",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                  typing === value
                    ? "border-brand bg-brand-tint text-brand-text"
                    : "text-text-2 hover:bg-accent hover:text-foreground"
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Solo en WhatsApp. Para mostrarlo, WhatsApp marca como leído el mensaje del cliente en cuanto el agente
            empieza a responder.
          </p>
        </fieldset>

        {canEdit ? (
          <Button disabled={saving} onClick={() => void guardar()}>
            {saving ? "Guardando…" : "Guardar ritmo"}
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            Solo el dueño o un administrador puede cambiar el ritmo de respuesta del agente.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function SecondsField({
  id,
  label,
  hint,
  value,
  onChange,
  useDefault,
  onUseDefault,
  defaultLabel,
  max,
  disabled,
  error,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  useDefault: boolean;
  onUseDefault: (v: boolean) => void;
  defaultLabel: string;
  max: number;
  disabled: boolean;
  error?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Input
            id={id}
            type="number"
            inputMode="decimal"
            min={0}
            max={max}
            step={0.5}
            className="w-24"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled || useDefault}
            aria-invalid={!!error}
            aria-describedby={`${id}-hint`}
          />
          <span className="text-sm text-muted-foreground">segundos</span>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="h-4 w-4 accent-primary"
            checked={useDefault}
            onChange={(e) => onUseDefault(e.target.checked)}
            disabled={disabled}
          />
          Usar el valor por defecto ({defaultLabel})
        </label>
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
