"use client";

import type { NodeProps } from "@xyflow/react";
import { describeStep } from "@/lib/automation-dto";
import { metaOfNode, type CanvasNodeData } from "@/lib/automation-canvas";
import { ICONS } from "../node-icons";
import { useCanvasRefs } from "../canvas-context";
import { buttonLabels } from "@/lib/whatsapp-buttons-ui";
import { NodeShell } from "./node-shell";

/** Enviar un mensaje de WhatsApp: vista previa del texto o de la plantilla. */
export function MessageNode({ data, selected }: NodeProps & { data: CanvasNodeData }) {
  const refs = useCanvasRefs();
  if (data.kind !== "step") return null;
  const { title, detail } = describeStep({ stepType: data.stepType, config: { ...data.config, buttons: undefined } }, refs.templates, refs);
  const labels = buttonLabels(data.config);
  return (
    <NodeShell
      icon={ICONS[metaOfNode(data).icon]}
      tone={metaOfNode(data).tone}
      title={title}
      detail={detail ?? "Sin mensaje: configúralo en el panel."}
      selected={selected}
      issues={data.issues}
      outputs={[{ id: "default", label: "Siguiente" }]}
    >
      {labels.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label={`${labels.length} botones`}>
          {labels.map((l, i) => (
            <span key={`${l}-${i}`} className="max-w-full truncate rounded-full border bg-subtle px-2 py-0.5 text-[11px] text-text-2">
              {l}
            </span>
          ))}
        </div>
      )}
    </NodeShell>
  );
}
