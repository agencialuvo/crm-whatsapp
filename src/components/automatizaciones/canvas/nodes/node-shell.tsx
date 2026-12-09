"use client";

import type { ReactNode } from "react";
import { Handle, Position } from "@xyflow/react";
import { AlertTriangle, type LucideIcon } from "lucide-react";
import type { NodeIssues, NodeTone } from "@/lib/automation-canvas";
import { TONE_STYLES } from "../node-icons";
import { RoleChip } from "../role-chip";
import { cn } from "@/lib/utils";
import type { EdgeHandle } from "@/lib/automation";


/**
 * El ancho de un bloque según cuántas salidas rotuladas tiene: 240 px con una o dos; 320 px hasta cinco (esperar respuesta, un
 * switch corto); y 384 px con más, para que cada columna conserve ~64 px. `max-w-[85vw]` evita que se salga en pantallas chicas.
 */
export function widthForOutputs(count: number): string {
  if (count > 5) return "w-96 max-w-[85vw]";
  if (count > 2) return "w-80 max-w-[85vw]";
  return "w-60";
}

/**
 * La carcasa común de todos los bloques del lienzo: encabezado con icono y título, cuerpo con el resumen de lo
 * configurado, insignia de problemas y las asas de salida rotuladas. Alto contraste y sin adornos.
 */
export function NodeShell({
  icon: Icon,
  title,
  detail,
  tone,
  selected,
  issues,
  target = true,
  outputs,
  width,
  children,
}: {
  icon: LucideIcon;
  title: string;
  detail?: string | null;
  tone: NodeTone;
  selected?: boolean;
  issues?: NodeIssues;
  /** Asa de entrada (arriba). El disparador no tiene. */
  target?: boolean;
  /** Las salidas (abajo), con su rótulo. Una sola sin rótulo = el «siguiente» normal. */
  outputs: { id: EdgeHandle; label: string; tone?: "yes" | "no" }[];
  width?: string;
  children?: ReactNode;
}) {
  const errors = issues?.errors.length ?? 0;
  const warnings = issues?.warnings.length ?? 0;
  const labelled = outputs.length > 1;
  const boxWidth = width ?? widthForOutputs(outputs.length);
  return (
    <div
      className={cn(
        "rounded-lg border bg-card text-left shadow-sm transition-shadow",
        boxWidth,
        // Borde izquierdo grueso del color del rol: se reconoce el tipo de bloque de lejos.
        "border-l-4",
        TONE_STYLES[tone].bar,
        selected ? "border-brand ring-2 ring-brand" : "border-border-strong",
        errors > 0 && "border-danger-soft",
        // El asa de salida cuelga del borde inferior: sin rótulos, la carcasa termina en el cuerpo.
        "relative"
      )}
    >
      {target && <Handle type="target" position={Position.Top} />}

      {/* Dos filas: el título (hasta 2 líneas, nunca recortado a una sola) y, debajo, el rol y las insignias, que no
          compiten con él por el ancho. Un nombre largo ya no deja ilegible el rol. */}
      <div className={cn("space-y-1 rounded-t-md px-3 py-2", TONE_STYLES[tone].head)}>
        <div className="flex items-start gap-2">
          <Icon className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} aria-hidden />
          <p title={title} className="line-clamp-2 min-w-0 flex-1 break-words text-[13px] font-semibold leading-snug">
            {title}
          </p>
        </div>
        <div className="flex items-center justify-between gap-2 pl-6">
          <RoleChip tone={tone} plain />
          {(errors > 0 || warnings > 0) && (
            <span
              title={[...(issues?.errors ?? []), ...(issues?.warnings ?? [])].join("\n")}
              className={cn("inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold", errors > 0 ? "bg-danger-tint text-danger-text" : "bg-warning-tint text-warning-text")}
            >
              <AlertTriangle className="h-3 w-3" aria-hidden />
              {errors + warnings}
            </span>
          )}
        </div>
      </div>

      {(detail || children) && (
        <div className="space-y-1 px-3 py-2">
          {detail && (
            <p title={detail} className="line-clamp-3 break-words text-xs text-text-2">
              {detail}
            </p>
          )}
          {children}
        </div>
      )}

      {labelled ? (
        <div className="flex border-t border-border-strong">
          {outputs.map((o) => (
            <div
              key={o.id}
              title={o.label}
              className={cn(
                // Cada salida con su columna (un mínimo para que el rótulo respire), separadas por una línea fina; el
                // rótulo puede ocupar dos líneas en vez de cortarse.
                "relative min-w-[3.25rem] flex-1 border-l border-border px-1 pb-3 pt-1 text-center text-[11px] font-semibold leading-tight first:border-l-0",
                o.tone === "yes" ? "text-success-text" : o.tone === "no" ? "text-danger-text" : "text-text-3"
              )}
            >
              <span className="line-clamp-2 break-words">{o.label}</span>
              <Handle type="source" position={Position.Bottom} id={o.id} />
            </div>
          ))}
        </div>
      ) : (
        outputs[0] && <Handle type="source" position={Position.Bottom} id={outputs[0].id} />
      )}
    </div>
  );
}
