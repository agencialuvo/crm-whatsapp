/**
 * Módulo SALON — métricas de negocio del Panel: el ciclo de recompra de los clientes. Solo cuentas puras (sin base de datos), para poder
 * probarlas; las consultas viven en `src/server/business/business-insights.ts`.
 *
 * Todo el dinero va en centavos enteros.
 */

import {
  DEFAULT_CYCLE_OPTIONS,
  cleanHistory,
  daysBetween,
  resolveCycle,
  robustMedian,
  type CycleLevel,
  type CycleOptions,
} from "@/lib/salon/visits";

/* ------------------------------ ciclo de recompra ------------------------------ */

/** Con menos intervalos entre visitas que esto, el promedio no es de fiar y no se avisa a nadie. */
export const MIN_CYCLE_INTERVALS = DEFAULT_CYCLE_OPTIONS.globalMinIntervals;
export const MIN_OWN_INTERVALS = DEFAULT_CYCLE_OPTIONS.ownMinIntervals;
export const MIN_GROUP_INTERVALS = DEFAULT_CYCLE_OPTIONS.groupMinIntervals;
/** Desde qué fracción del ciclo un cliente ya está «por vencer». */
export const CYCLE_SOON_FROM = 0.8;
/** Pasado este múltiplo del ciclo se da al cliente por perdido (ya no es un recordatorio, es reconquista). */
export const CYCLE_LOST_AFTER = 2;
export const MAX_REMINDER_LIST = 5;

export { daysBetween };

/**
 * Un cliente con los días (AAAA-MM-DD, en la zona del negocio) en que vino. `days` = días de atención normal;
 * `promoDays` = días en que TODO fue promocional (descuento de cumpleaños): cuentan como visita pero no como intervalo.
 * La definición de visita está en `src/lib/salon/visits.ts`.
 */
export type CycleClientInput = {
  id: string;
  name: string;
  phone: string | null;
  days: string[];
  promoDays?: string[];
  /** Su servicio u oferta habitual (llave y nombre): el grupo del ciclo intermedio. `null`/ausente = no se sabe. */
  group?: { key: string; name: string } | null;
};

export type ReminderStatus = "soon" | "due" | "lost";

export type ReminderClientDto = {
  id: string;
  name: string;
  phone: string | null;
  lastVisit: string;
  /** Días desde su última visita. */
  daysSince: number;
  status: Exclude<ReminderStatus, "lost">;
  /** El ciclo con que se le midió y de dónde salió (el suyo o el de todo el negocio). */
  cycleDays: number;
  cycleSource: CycleLevel;
  /** Nombre del servicio u oferta cuyo ciclo se usó (solo con `cycleSource: "group"`). */
  cycleGroup?: string | null;
  /** Si ya se le recordó por esta ausencia o hace poco (lo agrega el servidor; la cuenta pura no lo conoce). */
  reminder?: ReminderMarkDto | null;
};

/** El último recordatorio registrado de un cliente. */
export type ReminderMarkDto = {
  /** Día (AAAA-MM-DD, zona del negocio) en que se registró. */
  day: string;
  channel: "engine" | "wa_link";
  /** `true` mientras sigue frenado: misma ausencia o dentro del enfriamiento. */
  holding: boolean;
  /** En qué quedó: en cola, enviado, no salió o WhatsApp abierto. */
  state?: "queued" | "sent" | "failed" | "opened";
};

/** Cómo salen los recordatorios en este negocio (lo agrega el servidor). */
export type RemindConfigDto = {
  /** El módulo de Automatizaciones está disponible (sin él «Recordar» usa el respaldo con enlace y lo registra). */
  engine: boolean;
  /** El flujo MANUAL elegido (con su nombre), o `null`: sin flujo, «Recordar» abre WhatsApp. */
  flowId: string | null;
  flowName: string | null;
  autoEnabled: boolean;
  cooldownDays: number;
  /** Los números son «de hoy»: solo entonces se puede recordar (un periodo pasado no manda mensajes). */
  remindable: boolean;
};

export type RepurchaseDto = {
  /** Cómo salen los recordatorios; lo agrega el servidor (`getRepurchaseCycle`). */
  remind?: RemindConfigDto;
  /** Cada cuántos días vuelve un cliente, en promedio (1 decimal) de los intervalos limpios; `null` sin visitas repetidas. */
  avgDays: number | null;
  /** La mediana robusta: el ciclo típico, sin extremos ni quien volvió tras un año. */
  medianDays: number | null;
  /** Clientes con 2 o más visitas (ya juntadas las pegadas). */
  clients: number;
  /** Intervalos limpios medidos. */
  intervals: number;
  /** Hay intervalos suficientes (`MIN_CYCLE_INTERVALS`) para fiarse del ciclo y avisar. */
  reliable: boolean;
  /** Qué se dejó fuera del cálculo para no contaminarlo. */
  cleaning: {
    /** Visitas promocionales (sus intervalos no cuentan). */
    promoVisits: number;
    /** Visitas pegadas a la anterior (≤ umbral) que se juntaron con ella. */
    shortVisits: number;
    /** Intervalos extremos descartados por la mediana robusta. */
    outlierIntervals: number;
  };
  /** Con cuántos clientes se midió cada nivel del ciclo (solo cuando es fiable): el suyo, el de su servicio o el del negocio. */
  cycleLevels: Record<CycleLevel, number>;
  reminders: {
    /** Ya casi les toca volver (80 a 100 % del ciclo). */
    soon: number;
    /** Ya pasaron su ciclo (100 a 200 %). */
    due: number;
    /** Pasaron más del doble del ciclo. */
    lost: number;
    /** Los más urgentes entre «por vencer» y «vencidos» (el de mayor retraso primero). */
    list: ReminderClientDto[];
  };
};

/** Cómo va un cliente respecto a su ciclo: el cociente días-sin-venir ÷ ciclo decide el estado. */
export function reminderStatus(daysSince: number, cycleDays: number): ReminderStatus | null {
  if (cycleDays <= 0) return null;
  const ratio = daysSince / cycleDays;
  if (ratio >= CYCLE_LOST_AFTER) return "lost";
  if (ratio >= 1) return "due";
  if (ratio >= CYCLE_SOON_FROM) return "soon";
  return null;
}

/**
 * El ciclo de recompra. Cada cliente aporta sus intervalos LIMPIOS (sin visitas promocionales y juntando las pegadas); el
 * ciclo del negocio es la mediana robusta de todos (cada cliente con tope, para que nadie pese de más) y a cada cliente se
 * le mide con su ciclo propio si tiene historial suficiente, o con el del negocio. `asOf` (AAAA-MM-DD) es «hoy».
 */
export function computeRepurchase(
  clients: CycleClientInput[],
  asOf: string,
  options?: Partial<CycleOptions>,
  /** Cuántos clientes lleva la lista (por defecto 5; el servidor pide todos para frenar a los ya recordados antes de recortar). */
  listLimit: number = MAX_REMINDER_LIST
): RepurchaseDto {
  const o = { ...DEFAULT_CYCLE_OPTIONS, ...options };
  const pooled: number[] = [];
  const cleaning = { promoVisits: 0, shortVisits: 0, outlierIntervals: 0 };
  const eligible: { client: CycleClientInput; gaps: number[]; last: string }[] = [];
  /** Intervalos por servicio habitual: lo que cada cliente aporta a su grupo (con el mismo tope que el global). */
  const groupPools = new Map<string, number[]>();

  for (const client of clients) {
    const h = cleanHistory(
      [...client.days.map((day) => ({ day, promo: false })), ...(client.promoDays ?? []).map((day) => ({ day, promo: true }))],
      o
    );
    cleaning.promoVisits += h.promoVisits;
    cleaning.shortVisits += h.absorbed;
    if (h.visits < 2 || h.lastDay === null) continue;
    const recent = h.gaps.slice(-o.clientGapCap);
    pooled.push(...recent);
    if (client.group) {
      const pool = groupPools.get(client.group.key) ?? [];
      pool.push(...recent);
      groupPools.set(client.group.key, pool);
    }
    eligible.push({ client, gaps: recent, last: h.lastDay });
  }

  const empty = { soon: 0, due: 0, lost: 0, list: [] as ReminderClientDto[] };
  if (pooled.length === 0) {
    return {
      avgDays: null,
      medianDays: null,
      clients: 0,
      intervals: 0,
      reliable: false,
      cleaning,
      cycleLevels: { own: 0, group: 0, global: 0 },
      reminders: empty,
    };
  }
  const robust = robustMedian(pooled, o);
  cleaning.outlierIntervals = robust.discarded;
  const avg = Math.round((pooled.reduce((n, g) => n + g, 0) / pooled.length) * 10) / 10;
  const reliable = pooled.length >= o.globalMinIntervals;

  const reminders = { ...empty, list: [] as (ReminderClientDto & { ratio: number })[] };
  const cycleLevels: Record<CycleLevel, number> = { own: 0, group: 0, global: 0 };
  if (reliable) {
    for (const { client, gaps, last } of eligible) {
      const cycle = resolveCycle(
        { own: gaps, group: client.group ? groupPools.get(client.group.key) : undefined, global: pooled },
        o
      );
      if (!cycle) continue;
      cycleLevels[cycle.level] += 1;
      const daysSince = Math.max(0, daysBetween(last, asOf));
      const status = reminderStatus(daysSince, cycle.days);
      if (status === null) continue;
      reminders[status] += 1;
      if (status !== "lost") {
        reminders.list.push({
          id: client.id,
          name: client.name,
          phone: client.phone,
          lastVisit: last,
          daysSince,
          status,
          cycleDays: cycle.days,
          cycleSource: cycle.level,
          cycleGroup: cycle.level === "group" ? (client.group?.name ?? null) : null,
          ratio: daysSince / cycle.days,
        });
      }
    }
    reminders.list.sort((a, b) => b.ratio - a.ratio || a.name.localeCompare(b.name));
  }

  return {
    avgDays: avg,
    medianDays: robust.days,
    clients: eligible.length,
    intervals: pooled.length,
    reliable,
    cleaning,
    cycleLevels,
    reminders: {
      soon: reminders.soon,
      due: reminders.due,
      lost: reminders.lost,
      list: reminders.list.slice(0, listLimit).map(({ ratio: _ratio, ...c }) => c),
    },
  };
}

/**
 * ¿La fecha de la venta (`AAAA-MM-DD`) cae en el MES de cumpleaños del cliente? La estrategia
 * del negocio es de todo el mes, no solo del día. Sin mes cargado, o con una fecha ilegible,
 * es que no.
 */
export function isBirthdayMonth(month: number | null | undefined, ymd: string): boolean {
  if (!month) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return !!m && Number(m[2]) === month;
}

/* ------------------------------ cumpleaños del mes ------------------------------ */

/**
 * Los cumpleaños por cercanía a hoy: primero hoy y los que vienen (el más próximo arriba) y, al final,
 * los que ya pasaron este mes, del más reciente al más antiguo. Empate de día: por nombre.
 * `todayDay` es el día del mes de hoy en la zona del negocio.
 */
export function sortBirthdaysByProximity<T extends { day: number; name: string }>(clients: readonly T[], todayDay: number): T[] {
  const rank = (c: T) => (c.day >= todayDay ? c.day - todayDay : Number.MAX_SAFE_INTEGER - c.day);
  return [...clients].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
