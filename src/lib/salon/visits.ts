/**
 * Módulo SALON — la definición ÚNICA de «visita» y de «frecuencia real» de un cliente. Solo cuentas puras (sin base de
 * datos): las consultas viven en `src/server/business/visits.ts` y las usan el Panel (Ciclo de recompra) y las condiciones de
 * las Automatizaciones (`contactFacts`), para que ambos partan del mismo hecho.
 *
 * Una VISITA es un DÍA (AAAA-MM-DD, en la zona del negocio) en que el cliente fue atendido de verdad:
 *   · una venta cobrada en Caja con el cliente identificado, o
 *   · una cita `realizada`.
 * Varios eventos el mismo día son UNA visita, y el día solo es «promocional» si TODOS sus eventos lo fueron.
 * Se excluyen contactos y citas del Laboratorio (lo hace la consulta). Una venta anulada se BORRA (no hay estado
 * «anulada»): simplemente deja de existir y la visita desaparece con ella.
 *
 * Marcas de este archivo:
 *   [V] = ya existía y se conserva tal cual (días enteros, mediana, un día = una visita).
 *   [I] = nuevo en el Paso 1; criterio inferido y ajustable (los umbrales viven en `DEFAULT_CYCLE_OPTIONS`).
 */

const DAY_MS = 86_400_000;

/** [V] Días enteros entre dos fechas AAAA-MM-DD (sin zona: las dos ya son días del negocio). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** [V] La mediana de una lista YA ORDENADA de menor a mayor. */
export function median(sorted: readonly number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/* ------------------------------ opciones (todo ajustable) ------------------------------ */

export type CycleOptions = {
  /** [I] Una visita a este número de días o menos de la anterior es la MISMA atención (retoque, corrección), no una recompra. */
  minIntervalDays: number;
  /** [I] Intervalos propios mínimos (limpios) para usar el ciclo del propio cliente. */
  ownMinIntervals: number;
  /** [I] Intervalos mínimos para usar el ciclo de un grupo (servicio o categoría). */
  groupMinIntervals: number;
  /** [I] Intervalos mínimos para usar el ciclo de todo el negocio. */
  globalMinIntervals: number;
  /** [I] De cada cliente solo cuentan sus últimos N intervalos en el ciclo global: nadie pesa más que los demás. */
  clientGapCap: number;
  /** [I] Con al menos esta cantidad de intervalos se descartan los extremos (mediana ± K·MAD). */
  outlierMinSamples: number;
  /** [I] K de la regla MAD (3 = descarta lo que se aleja más de ~3 desviaciones robustas). */
  outlierMadK: number;
};

export const DEFAULT_CYCLE_OPTIONS: CycleOptions = {
  minIntervalDays: 3,
  ownMinIntervals: 3,
  groupMinIntervals: 5,
  globalMinIntervals: 5,
  clientGapCap: 8,
  outlierMinSamples: 5,
  outlierMadK: 3,
};

const opts = (o?: Partial<CycleOptions>): CycleOptions => ({ ...DEFAULT_CYCLE_OPTIONS, ...o });

/* ------------------------------ la visita ------------------------------ */

/** Un evento que prueba una atención: el día local y si fue una atención promocional (descuento de cumpleaños). */
export type VisitEvent = { day: string; promo: boolean };
/** Una visita ya unificada por día. */
export type VisitDay = { day: string; promo: boolean };

/**
 * [V] un día = una visita, [I] y es promocional solo si TODOS sus eventos lo fueron (si ese día también hubo una
 * atención normal —p. ej. una venta con descuento y una cita sin él—, la visita cuenta como normal). Orden ascendente.
 */
export function foldVisitDays(events: readonly VisitEvent[]): VisitDay[] {
  const byDay = new Map<string, boolean>();
  for (const e of events) {
    const prev = byDay.get(e.day);
    byDay.set(e.day, prev === undefined ? e.promo : prev && e.promo);
  }
  return [...byDay]
    .map(([day, promo]) => ({ day, promo }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/**
 * [I] Junta las visitas pegadas: una visita a `minIntervalDays` o menos de la visita ANTERIOR CONSERVADA se absorbe en ella
 * (el ancla es la primera del grupo). Así un retoque a los 2 días no crea un intervalo de 2 ni acorta el siguiente: A(0),
 * B(2), C(30) da un solo intervalo de 30, no [2, 28]. El grupo es promocional solo si todas sus visitas lo son.
 */
export function collapseVisits(days: readonly VisitDay[], minIntervalDays: number): { visits: VisitDay[]; absorbed: number } {
  const visits: VisitDay[] = [];
  let absorbed = 0;
  for (const v of days) {
    const last = visits[visits.length - 1];
    if (last && daysBetween(last.day, v.day) <= minIntervalDays) {
      last.promo = last.promo && v.promo;
      absorbed += 1;
    } else {
      visits.push({ ...v });
    }
  }
  return { visits, absorbed };
}

export type CleanHistory = {
  /** Intervalos limpios en días, en orden cronológico. */
  gaps: number[];
  /** Visitas que quedan tras juntar las pegadas. */
  visits: number;
  /** Visitas pegadas que se absorbieron (retoques, correcciones). */
  absorbed: number;
  /** Visitas que quedaron como promocionales (sus intervalos no entran). */
  promoVisits: number;
  /** El último día en que vino, de CUALQUIER tipo: una visita con descuento también fue una visita. */
  lastDay: string | null;
};

/**
 * [I] El historial limpio de un cliente: de sus visitas sale la lista de intervalos que SÍ describen su frecuencia. Un
 * intervalo toca una visita promocional (la que vino por el descuento, o la siguiente medida desde ella) → no se usa.
 * `lastDay` (para «cuántos días sin venir») sí cuenta todo.
 */
export function cleanHistory(events: readonly VisitEvent[], options?: Partial<CycleOptions>): CleanHistory {
  const o = opts(options);
  const folded = foldVisitDays(events);
  const { visits, absorbed } = collapseVisits(folded, o.minIntervalDays);
  const gaps: number[] = [];
  for (let i = 1; i < visits.length; i++) {
    if (visits[i - 1]!.promo || visits[i]!.promo) continue;
    gaps.push(daysBetween(visits[i - 1]!.day, visits[i]!.day));
  }
  return {
    gaps,
    visits: visits.length,
    absorbed,
    promoVisits: visits.filter((v) => v.promo).length,
    lastDay: folded.length ? folded[folded.length - 1]!.day : null,
  };
}

/* ------------------------------ mediana robusta ------------------------------ */

export type RobustCycle = { days: number | null; used: number; discarded: number };

/**
 * [I] La frecuencia habitual: la mediana de los intervalos tras descartar los extremos con la regla MAD
 * (|x − mediana| > K · 1,4826 · MAD). Con pocas muestras (menos de `outlierMinSamples`) o MAD = 0 (más de la mitad
 * iguales) no se descarta nada: la mediana sola ya es robusta. Nunca descarta todo.
 */
export function robustMedian(gaps: readonly number[], options?: Partial<CycleOptions>): RobustCycle {
  const o = opts(options);
  if (gaps.length === 0) return { days: null, used: 0, discarded: 0 };
  const sorted = [...gaps].sort((a, b) => a - b);
  const m = median(sorted);
  if (sorted.length < o.outlierMinSamples) return { days: m, used: sorted.length, discarded: 0 };
  const mad = median(sorted.map((g) => Math.abs(g - m)).sort((a, b) => a - b));
  if (mad === 0) return { days: m, used: sorted.length, discarded: 0 };
  const limit = o.outlierMadK * 1.4826 * mad;
  const kept = sorted.filter((g) => Math.abs(g - m) <= limit);
  if (kept.length === 0) return { days: m, used: sorted.length, discarded: 0 };
  return { days: median(kept), used: kept.length, discarded: sorted.length - kept.length };
}

/* ------------------------------ servicio habitual ------------------------------ */

/** Un día de visita con lo que se atendió ese día (`item` = llave del servicio u oferta; `null` si no se sabe o es «Otro»). */
export type VisitItem = { day: string; item: string | null; itemName: string | null };

/**
 * [I] El servicio u oferta HABITUAL de un cliente: el que más veces se repite en sus visitas (un día cuenta una vez por
 * servicio). Empate → el más reciente. Sin ningún servicio conocido → `null`. Es el grupo del ciclo intermedio: el catálogo
 * no tiene «categoría», así que el servicio es la unidad neutra de rubro (un corte, una limpieza, un plan, una consulta).
 */
export function habitualItem(visits: readonly VisitItem[]): { key: string; name: string } | null {
  const tally = new Map<string, { n: number; last: string; name: string }>();
  for (const v of visits) {
    if (!v.item) continue;
    const t = tally.get(v.item) ?? { n: 0, last: "", name: v.itemName ?? "" };
    t.n += 1;
    if (v.day >= t.last) {
      t.last = v.day;
      if (v.itemName) t.name = v.itemName;
    }
    tally.set(v.item, t);
  }
  let best: { key: string; n: number; last: string; name: string } | null = null;
  for (const [key, t] of tally) {
    if (!best || t.n > best.n || (t.n === best.n && t.last > best.last)) best = { key, ...t };
  }
  return best ? { key: best.key, name: best.name } : null;
}

/* ------------------------------ ciclo escalonado ------------------------------ */

export type CycleLevel = "own" | "group" | "global";
export type CycleResolution = { days: number; level: CycleLevel; intervals: number };

/**
 * [I] El ciclo que se le aplica a UN cliente, de lo más personal a lo más general: el suyo (si tiene suficientes
 * intervalos limpios), el de su servicio/categoría y el de todo el negocio. Sin suficientes datos en ningún nivel → `null`
 * (no se avisa). El grupo es el servicio habitual del cliente (`habitualItem`); sin él o con pocos datos se salta al negocio.
 * El ciclo nunca baja de 1 día.
 */
export function resolveCycle(
  tiers: { own?: readonly number[]; group?: readonly number[]; global?: readonly number[] },
  options?: Partial<CycleOptions>
): CycleResolution | null {
  const o = opts(options);
  const order: [CycleLevel, readonly number[] | undefined, number][] = [
    ["own", tiers.own, o.ownMinIntervals],
    ["group", tiers.group, o.groupMinIntervals],
    ["global", tiers.global, o.globalMinIntervals],
  ];
  for (const [level, gaps, min] of order) {
    if (!gaps || gaps.length < min) continue;
    const r = robustMedian(gaps, o);
    if (r.days !== null) return { days: Math.max(1, r.days), level, intervals: gaps.length };
  }
  return null;
}
