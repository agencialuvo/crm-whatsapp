"use client";

import { useEffect, useRef, useState } from "react";
import { HeaderTools } from "@/components/header-tools";
import type {
  AdsBlockDto,
  BotBlockDto,
  HygieneBlockDto,
  SalesBlockDto,
} from "@/lib/analytics";
import { filtersFor, VISTA_INICIAL, VISTA_POR_CAMPANA, type AdsView } from "@/lib/ads-nav";
import { AdsSection } from "./ads-section";
import { BotSection } from "./bot-section";
import { HygieneSection } from "./hygiene-section";
import { defaultRange, RangePicker, type Range } from "./range-picker";
import { SalesSection } from "./sales-section";
import { PAGE_CONTAINER } from "@/lib/page-container";

type Block<T> = { data: T | null; loading: boolean; error: string | null };

const inicial = <T,>(): Block<T> => ({ data: null, loading: true, error: null });

/**
 * Pide un bloque y lo deja en su estado. Mientras llega, CONSERVA lo anterior
 * (la sección lo atenúa): vaciar en cada cambio de rango haría saltar la
 * pantalla. Una respuesta que llega tarde, de un rango que ya no es el
 * elegido, se descarta con el `AbortSignal`.
 */
async function cargar<T>(
  url: string,
  set: (update: (prev: Block<T>) => Block<T>) => void,
  signal: AbortSignal
): Promise<void> {
  set((prev) => ({ ...prev, loading: true, error: null }));
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch {
    if (signal.aborted) return;
    set(() => ({ data: null, loading: false, error: "No se pudo cargar. Revisa tu conexión." }));
    return;
  }
  const body = (await res.json().catch(() => null)) as
    | (T & { error?: { message?: string } })
    | null;
  if (signal.aborted) return;
  if (!res.ok || !body) {
    set(() => ({
      data: null,
      loading: false,
      error: body?.error?.message ?? "No se pudo calcular este bloque.",
    }));
    return;
  }
  set(() => ({ data: body, loading: false, error: null }));
}

/**
 * 019 — Pantalla Resultados.
 *
 * Cada bloque carga por su cuenta: son una veintena de consultas repartidas en
 * cuatro grupos, y en una sola respuesta el más lento retrasaría a los tres
 * rápidos. Así la pantalla pinta en cascada y un bloque roto muestra su propio
 * error sin tumbar el resto.
 */
export function ResultsClient({
  currency,
  agenda,
  today,
}: {
  currency: string;
  agenda: boolean;
  /** Hoy en la zona del negocio (`YYYY-MM-DD`), resuelto en el servidor. */
  today: string;
}) {
  const [range, setRange] = useState<Range>(() => defaultRange(today));
  const [sales, setSales] = useState<Block<SalesBlockDto>>(inicial);
  const [ads, setAds] = useState<Block<AdsBlockDto>>(inicial);
  const [adsView, setAdsViewRaw] = useState<AdsView>(VISTA_INICIAL);
  // 039 — Mientras Meta trae el gasto del rango se vuelve a preguntar cada pocos segundos (con tope).
  const [tick, setTick] = useState(0);
  // La vista arranca por campaña si hay conector, salvo que la persona ya haya elegido otra.
  const tocoLaVista = useRef(false);
  const setAdsView = (v: AdsView) => {
    tocoLaVista.current = true;
    setAdsViewRaw(v);
  };
  const [bot, setBot] = useState<Block<BotBlockDto>>(inicial);
  const [hygiene, setHygiene] = useState<Block<HygieneBlockDto>>(inicial);

  useEffect(() => {
    const ctl = new AbortController();
    const q = `from=${range.from}&to=${range.to}`;
    void cargar(`/api/analytics/sales?${q}`, setSales, ctl.signal);
    void cargar(`/api/analytics/bot?${q}`, setBot, ctl.signal);
    return () => ctl.abort();
  }, [range]);

  // 038 — Anuncios: además del rango, depende del nivel y de los filtros. Aparte para que cambiar de
  // campaña no recalcule ventas ni agente.
  useEffect(() => {
    const ctl = new AbortController();
    // 040 — Lo que la pestaña filtra viene de las casillas de arriba; las marcadas en ella solo cambian el Total.
    const f = filtersFor(adsView);
    const p = new URLSearchParams({ from: range.from, to: range.to, group: adsView.group });
    if (f.campaignIds.length > 0) p.set("campaignIds", f.campaignIds.join(","));
    if (f.adsetIds.length > 0) p.set("adsetIds", f.adsetIds.join(","));
    if (f.selected.length > 0) p.set("selected", f.selected.join(","));
    void cargar(`/api/analytics/ads?${p.toString()}`, setAds, ctl.signal);
    return () => ctl.abort();
  }, [range, adsView, tick]);

  useEffect(() => setTick(0), [range]);

  const hier = ads.data?.hierarchy ?? null;
  useEffect(() => {
    if (!tocoLaVista.current && hier && (hier.connected || hier.hasData)) {
      setAdsViewRaw(VISTA_POR_CAMPANA);
      tocoLaVista.current = true;
    }
  }, [hier]);

  const sincronizando = hier?.syncing === true;
  useEffect(() => {
    if (!sincronizando || tick >= 12) return;
    const t = setTimeout(() => setTick((n) => n + 1), 8000);
    return () => clearTimeout(t);
  }, [sincronizando, tick, ads.data]);

  // La higiene describe el AHORA: no depende del rango elegido.
  useEffect(() => {
    const ctl = new AbortController();
    void cargar("/api/analytics/hygiene", setHygiene, ctl.signal);
    return () => ctl.abort();
  }, []);

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-6 sm:py-4">
        <div className="min-w-0">
          <h2 className="text-[17px] font-bold tracking-tight">Resultados</h2>
          <p className="text-xs text-text-3">
            Ventas, el trabajo del agente, de dónde llegan y qué se está cayendo.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <RangePicker value={range} onChange={setRange} today={today} />
          <HeaderTools />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <div className={`${PAGE_CONTAINER} space-y-4`}>
          <SalesSection {...sales} currency={currency} />
          <AdsSection {...ads} view={adsView} onViewChange={setAdsView} />
          <BotSection {...bot} agenda={agenda} />
          <HygieneSection {...hygiene} currency={currency} />
        </div>
      </div>
    </div>
  );
}
