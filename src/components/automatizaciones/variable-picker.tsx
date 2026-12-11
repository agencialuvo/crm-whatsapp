"use client";

import { useEffect, useRef, useState } from "react";
import { Braces } from "lucide-react";
import {
  insertAtCursor,
  systemVariablesFor,
  undefinedVarRefs,
  type CustomVar,
  type SystemVariableGroup,
} from "@/lib/automation-variables";

/**
 * Automatizaciones — el botón «Insertar variable»: un menú agrupado en español (Contacto, Cita, Fechas…, «Mis variables»)
 * que pone la variable en la posición del cursor del campo al que sirve. Sin tecnología que recordar: el usuario elige y el
 * texto queda con su `{{…}}`. Las reglas (qué variable existe con cada disparador, cómo se inserta) son puras y viven en
 * `src/lib/automation-variables.ts`.
 */

/** El menú abierto (presentacional: se prueba sin navegador). */
export function VariableMenuList({
  groups,
  custom,
  onPick,
}: {
  groups: readonly SystemVariableGroup[];
  custom: readonly CustomVar[];
  onPick: (token: string) => void;
}) {
  return (
    <div role="menu" aria-label="Variables" className="max-h-72 w-72 overflow-y-auto rounded-md border bg-card p-1 shadow-lg">
      {custom.length > 0 && (
        <section aria-label="Mis variables">
          <h5 className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-text-3">Mis variables</h5>
          {custom.map((v) => (
            <button
              key={v.key}
              type="button"
              role="menuitem"
              onClick={() => onPick(v.token)}
              className="flex w-full flex-col rounded px-2 py-1.5 text-left text-sm hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none"
            >
              <span className="font-medium">{v.label}</span>
              <span className="font-mono text-[11px] text-text-3">{v.token}</span>
            </button>
          ))}
        </section>
      )}
      {groups.map((g) => (
        <section key={g.group} aria-label={g.label}>
          <h5 className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-text-3">{g.label}</h5>
          {g.items.map((v) => (
            <button
              key={v.token}
              type="button"
              role="menuitem"
              title={v.description}
              onClick={() => onPick(v.token)}
              className="flex w-full flex-col rounded px-2 py-1.5 text-left text-sm hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none"
            >
              <span className="font-medium">{v.label}</span>
              <span className="text-[11px] text-text-3">
                <span className="font-mono">{v.token}</span> · {v.description}
              </span>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}

type TextTarget = HTMLInputElement | HTMLTextAreaElement | null;

export function VariablePicker({
  triggerType,
  priorVars = [],
  getTarget,
  value,
  onChange,
  maxLength,
  disabled,
}: {
  triggerType: string;
  /** Las variables que fijan los pasos anteriores (`customVarsFrom`). */
  priorVars?: readonly CustomVar[];
  /** El campo que recibe la variable (se lee al elegir, para tomar la posición del cursor en ese momento). */
  getTarget: () => TextTarget;
  /** El valor actual del campo (controlado por quien lo usa). */
  value: string;
  onChange: (next: string) => void;
  maxLength?: number;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function pick(token: string) {
    const el = getTarget();
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? start;
    const res = insertAtCursor(value, start, end, token, maxLength);
    setOpen(false);
    if (!res.inserted) return;
    onChange(res.value);
    // El valor controlado se aplica en el siguiente pintado: ahí se devuelve el foco y se deja el cursor tras la variable.
    requestAnimationFrame(() => {
      const target = getTarget();
      if (!target) return;
      target.focus();
      target.setSelectionRange(res.caret, res.caret);
    });
  }

  return (
    <div ref={root} className="relative inline-block">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 rounded-md border bg-card px-2 py-1 text-xs font-medium text-text-2 hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Braces className="h-3.5 w-3.5" aria-hidden /> Insertar variable
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1">
          <VariableMenuList groups={systemVariablesFor(triggerType)} custom={priorVars} onPick={pick} />
        </div>
      )}
    </div>
  );
}

/**
 * Aviso NO bloqueante: el texto usa `{{vars.x}}` y ningún paso anterior la fija. Puede venir de «Código JavaScript» o de un
 * paso que aún no se agrega: por eso solo avisa, nunca impide guardar.
 */
export function UndefinedVarsNotice({ texts, known }: { texts: readonly string[]; known: ReadonlySet<string> }) {
  const missing = undefinedVarRefs(texts, known);
  if (missing.length === 0) return null;
  return (
    <p role="status" className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
      {missing.length === 1 ? "La variable" : "Las variables"} {missing.map((k) => `{{vars.${k}}}`).join(", ")}{" "}
      {missing.length === 1 ? "no la fija" : "no las fija"} ningún paso anterior, así que saldría vacía. Si la deja un paso de «Código
      JavaScript», ignora este aviso.
    </p>
  );
}
