"use client";

import { useCallback, useEffect, useState } from "react";

import { LiaLoader } from "@/components/lia-loader";
import { borrarIntro } from "@/lib/intro";
import { cn } from "@/lib/utils";

const DESVANECER_MS = 350;

/**
 * Cortina a pantalla completa tras iniciar sesión: la animación de LIA corre una vez y recién entonces se ve el
 * sistema. Se monta SIEMPRE y recuerda `activa`, para que un `router.refresh()` no la corte a la mitad.
 */
export function IntroLia({ activa }: { activa: boolean }) {
  const [visible, setVisible] = useState(activa);
  const [saliendo, setSaliendo] = useState(false);

  useEffect(() => {
    if (activa) setVisible(true);
  }, [activa]);

  const terminar = useCallback(() => {
    borrarIntro();
    setSaliendo(true);
  }, []);

  useEffect(() => {
    if (!saliendo) return;
    const t = setTimeout(() => {
      setVisible(false);
      setSaliendo(false);
    }, DESVANECER_MS);
    return () => clearTimeout(t);
  }, [saliendo]);

  if (!visible) return null;
  return (
    <div
      className={cn(
        "fixed inset-0 z-[200] flex items-center justify-center bg-background transition-opacity",
        saliendo && "pointer-events-none opacity-0"
      )}
      style={{ transitionDuration: `${DESVANECER_MS}ms` }}
    >
      <LiaLoader size={120} label="Entrando…" alTerminar={terminar} />
    </div>
  );
}
