import { CircleHelp } from "lucide-react";
import { Label as LabelSlot } from "@/components/ui/label";

/**
 * Icono «?» junto al título de un campo: al pasar el mouse (o enfocarlo con el teclado)
 * muestra para qué sirve y qué conviene escribir. Solo CSS: sin estado ni librerías.
 */
export function HelpTip({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  const tipId = `${id}-tip`;
  return (
    <span className="group/tip relative inline-flex align-middle">
      <button
        type="button"
        aria-label={`Ayuda: ${label}`}
        aria-describedby={tipId}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-text-3 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CircleHelp className="h-4 w-4" aria-hidden />
      </button>
      <span
        id={tipId}
        role="tooltip"
        className="pointer-events-none invisible absolute left-0 top-full z-50 mt-1.5 w-64 max-w-[80vw] rounded-md border bg-popover p-2.5 text-xs font-normal leading-snug text-popover-foreground opacity-0 shadow-md transition-opacity group-hover/tip:visible group-hover/tip:opacity-100 group-focus-within/tip:visible group-focus-within/tip:opacity-100"
      >
        {children}
      </span>
    </span>
  );
}

/** Título de campo con su ayuda al costado. */
export function LabelWithHelp({
  htmlFor,
  required,
  help,
  children,
}: {
  htmlFor: string;
  required?: boolean;
  help: React.ReactNode;
  children: string;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <LabelSlot htmlFor={htmlFor} required={required}>
        {children}
      </LabelSlot>
      <HelpTip id={htmlFor} label={children}>
        {help}
      </HelpTip>
    </div>
  );
}
