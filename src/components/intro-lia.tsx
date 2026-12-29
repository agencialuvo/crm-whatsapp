"use client";

import { useCallback, useEffect, useState } from "react";

import { DEFAULT_LOGO_SRC } from "@/lib/favicon-default";
import { borrarIntro } from "@/lib/intro";
import { cn } from "@/lib/utils";

const APARECER_MS = 450;
const MANTENER_MS = 500;
const DESVANECER_MS = 350;

/**
 * Cortina a pantalla completa tras iniciar sesión: el logo de LIA (siempre el oficial, no el de la cuenta) aparece, se queda un instante y deja ver el
 * sistema. Sin animaciones ni indicadores de carga. Se monta SIEMPRE y recuerda `activa`, para que un
 * `router.refresh()` no la corte a la mitad.
 */
export function IntroLia({ activa }: { activa: boolean }) {
  const [visible, setVisible] = useState(activa);
  const [fase, setFase] = useState<"entrando" | "visible" | "saliendo">("entrando");

  useEffect(() => {
    if (activa) {
      setVisible(true);
      setFase("entrando");
    }
  }, [activa]);

  const terminar = useCallback(() => {
    borrarIntro();
    setVisible(false);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const t1 = setTimeout(() => setFase("visible"), 30);
    const t2 = setTimeout(() => setFase("saliendo"), APARECER_MS + MANTENER_MS);
    const t3 = setTimeout(terminar, APARECER_MS + MANTENER_MS + DESVANECER_MS);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [visible, terminar]);

  if (!visible) return null;
  return (
    <div
      role="status"
      aria-label="Entrando…"
      className={cn(
        "fixed inset-0 z-[200] flex items-center justify-center bg-background transition-opacity",
        fase === "saliendo" && "pointer-events-none opacity-0"
      )}
      style={{ transitionDuration: `${DESVANECER_MS}ms` }}
    >
      {/* La cortina es opaca desde el primer pintado (el sistema no asoma); solo el logo aparece poco a poco. */}
      <div
        className={cn("transition-opacity", fase === "entrando" ? "opacity-0" : "opacity-100")}
        style={{ transitionDuration: `${APARECER_MS}ms` }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={DEFAULT_LOGO_SRC} alt="LIA" className="h-[110px] w-auto" />
      </div>
    </div>
  );
}
