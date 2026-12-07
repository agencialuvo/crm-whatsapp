"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CircleDollarSign } from "lucide-react";
import { badgeView, type BadgeTone, type CreditBadgeDto } from "@/lib/credits-badge";
import { cn } from "@/lib/utils";

/** Se refresca solo cada minuto (como la campanita) y al volver a la pestaña. */
const POLL_MS = 60_000;

const TONE: Record<BadgeTone, string> = {
  neutral: "bg-subtle text-text-2",
  warning: "border-warning-soft bg-warning-tint text-warning-text",
  danger: "border-danger-soft bg-danger-tint text-destructive",
};

type Reply = CreditBadgeDto & { canConfigure?: boolean };

/**
 * El indicador de monedas de la cabecera, justo antes de la campanita: ícono + cantidad. No pinta nada con las
 * monedas apagadas, mientras carga o si la consulta falla (el indicador es informativo: nada depende de él). Solo
 * quien configura el negocio tiene enlace a «Ajustes → Monedas»; el resto lo ve sin enlace. En modo sombra es siempre
 * neutro. No calcula nada de saldo: pinta lo que dice el servidor (`badgeView`).
 */
export function CreditsBadge() {
  const [data, setData] = useState<Reply | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/credits/balance").catch(() => null);
    if (!res?.ok) return;
    setData((await res.json().catch(() => null)) as Reply | null);
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const view = badgeView(data, { canConfigure: !!data?.canConfigure });
  if (!view) return null;

  const cls = cn(
    "inline-flex h-8 items-center gap-1.5 rounded-md border px-2 text-[13px] font-medium tabular-nums",
    TONE[view.tone],
    view.href && "hover:bg-accent hover:text-foreground"
  );
  const inner = (
    <>
      <CircleDollarSign className="h-4 w-4 shrink-0" strokeWidth={1.7} aria-hidden />
      <span data-testid="credits-badge-label">{view.label}</span>
    </>
  );
  const common = { className: cls, title: view.tooltip, "aria-label": `Monedas: ${view.label}. ${view.tooltip}`, "data-testid": "credits-badge", "data-tone": view.tone } as const;

  return view.href ? (
    <Link href={view.href} {...common}>
      {inner}
    </Link>
  ) : (
    <span {...common}>{inner}</span>
  );
}
