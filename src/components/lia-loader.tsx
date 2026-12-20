"use client";

import { useEffect, useRef } from "react";

import { animarGota } from "@/lib/lia-gota";
import { cn } from "@/lib/utils";

/**
 * Indicador de carga de LIA («gota madre», ver `lib/lia-gota.ts`). `size` es el
 * lado del lienzo, margen incluido: el isotipo ocupa cerca del 80 %.
 */
export function LiaLoader({
  size = 96,
  label = "Cargando…",
  className,
}: {
  size?: number;
  label?: string;
  className?: string;
}) {
  const lienzo = useRef<HTMLCanvasElement>(null);

  useEffect(() => (lienzo.current ? animarGota(lienzo.current, size) : undefined), [size]);

  return (
    <span role="status" className={cn("inline-flex", className)}>
      <canvas ref={lienzo} aria-hidden="true" style={{ width: size, height: size }} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
