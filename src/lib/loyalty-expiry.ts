import { addDaysISO } from "@/lib/time/slots";

/**
 * Vigencia de los premios de fidelización (PURA).
 *
 * Un hito puede llevar `expiresInDays`. Al desbloquearse, la tarjeta guarda cuándo se desbloqueó y hasta qué DÍA vale
 * (`expiresOn`, `AAAA-MM-DD` del negocio: vale todo ese día). Se guarda el DÍA, no un instante, para que «vence el 24»
 * signifique lo mismo para el cliente, el equipo y las automatizaciones sin importar la zona del servidor.
 *
 * Una tarjeta sin registro de desbloqueo (premios ganados antes de que existiera la vigencia) NO vence nunca.
 */

/** Tope de la vigencia de un premio: 10 años (más allá es casi seguro un error). */
export const REWARD_EXPIRY_MAX_DAYS = 3650;

export type RewardUnlockEntry = {
  /** Instante en que se desbloqueó (ISO 8601 UTC). */
  unlockedAt: string;
  /** Último día en que vale (`AAAA-MM-DD`, zona del negocio); `null` = no vence. */
  expiresOn: string | null;
};

/** `customer_loyalty_card.reward_unlocks`: por sellos del hito (`"4"`, `"8"`). */
export type RewardUnlocks = Record<string, RewardUnlockEntry>;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Lee `reward_unlocks` con tolerancia: una entrada con otra forma se descarta, nunca lanza. */
export function parseRewardUnlocks(raw: unknown): RewardUnlocks {
  const out: RewardUnlocks = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{1,4}$/.test(k) || !v || typeof v !== "object") continue;
    const e = v as { unlockedAt?: unknown; expiresOn?: unknown };
    if (typeof e.unlockedAt !== "string") continue;
    const expiresOn = typeof e.expiresOn === "string" && ISO_DAY.test(e.expiresOn) ? e.expiresOn : null;
    out[k] = { unlockedAt: e.unlockedAt, expiresOn };
  }
  return out;
}

/** El último día de vigencia de un premio que se desbloquea `today` (día del negocio), o `null` si el hito no vence. */
export function rewardExpiresOn(today: string, expiresInDays: number | null | undefined): string | null {
  if (!expiresInDays || !Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > REWARD_EXPIRY_MAX_DAYS) return null;
  return addDaysISO(today, expiresInDays);
}

/** Registra los hitos recién desbloqueados (reemplaza la entrada del mismo hito: un premio que se vuelve a ganar vuelve a vencer). */
export function withUnlocked(
  current: RewardUnlocks,
  unlocked: readonly { stamps: number; expiresInDays?: number | null }[],
  now: Date,
  today: string
): RewardUnlocks {
  const next: RewardUnlocks = { ...current };
  for (const m of unlocked) {
    next[String(m.stamps)] = { unlockedAt: now.toISOString(), expiresOn: rewardExpiresOn(today, m.expiresInDays) };
  }
  return next;
}

/** Quita el registro de un hito (se canjeó). */
export function withoutUnlocked(current: RewardUnlocks, stamps: number): RewardUnlocks {
  const next = { ...current };
  delete next[String(stamps)];
  return next;
}

/** ¿Ese registro ya venció `today`? (vale todo el día `expiresOn`). */
export function isRewardExpired(entry: Pick<RewardUnlockEntry, "expiresOn"> | undefined, today: string): boolean {
  return !!entry?.expiresOn && today > entry.expiresOn;
}

export type RewardStatus = "none" | "valid" | "expired";

/**
 * El estado de los premios de una tarjeta HOY: `none` = ningún premio alcanzado; `valid` = al menos uno alcanzado y vigente;
 * `expired` = tiene premios alcanzados pero todos vencidos. `expiresOn` = el vencimiento más próximo entre los vigentes
 * (`null` si ninguno vence) y `daysLeft` los días de calendario hasta él (0 = vence hoy).
 */
export function rewardStatusOf(input: {
  /** Sellos de los hitos que la tarjeta ya alcanza hoy. */
  reachedStamps: readonly number[];
  unlocks: RewardUnlocks;
  today: string;
}): { status: RewardStatus; expiresOn: string | null } {
  if (input.reachedStamps.length === 0) return { status: "none", expiresOn: null };
  let validCount = 0;
  let soonest: string | null = null;
  for (const s of input.reachedStamps) {
    const entry = input.unlocks[String(s)];
    if (isRewardExpired(entry, input.today)) continue;
    validCount++;
    if (entry?.expiresOn && (soonest === null || entry.expiresOn < soonest)) soonest = entry.expiresOn;
  }
  return validCount > 0 ? { status: "valid", expiresOn: soonest } : { status: "expired", expiresOn: null };
}

/** Tope de «avisar N días antes» del vencimiento de un premio. */
export const EXPIRY_REMINDER_MAX_DAYS = 90;
/** Si el flujo no dice otra cosa, el aviso sale 3 días antes. */
export const EXPIRY_REMINDER_DEFAULT_DAYS = 3;

const dayNumber = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y!, (m ?? 1) - 1, d ?? 1) / 86_400_000;
};

export type ExpiringReward = { stamps: number; expiresOn: string; daysLeft: number };

/**
 * Los premios de una tarjeta que ya entraron a la ventana de aviso: vencen dentro de `daysBefore` días o menos (hoy incluido: vale
 * todo su último día) y todavía no vencieron. Regla de ventana y no de «justo N días antes» para que un día sin barrido no se
 * pierda el aviso; la idempotencia (una vez por premio y vencimiento) la pone la llave del evento. No avisa el MISMO día en que se
 * ganó el premio (`unlockedDay`, día del negocio): ya recibió «¡ganaste!» y el aviso de vencimiento sería ruido.
 * Sin fecha de vencimiento (`expiresOn: null`) no hay nada que avisar. Pura.
 */
export function expiringRewards(
  unlocks: RewardUnlocks,
  today: string,
  daysBefore: number,
  unlockedDayOf: (unlockedAtISO: string) => string
): ExpiringReward[] {
  const out: ExpiringReward[] = [];
  const last = dayNumber(today) + daysBefore;
  for (const [k, e] of Object.entries(unlocks)) {
    if (!e.expiresOn) continue;
    const exp = dayNumber(e.expiresOn);
    if (exp < dayNumber(today) || exp > last) continue;
    if (unlockedDayOf(e.unlockedAt) === today) continue;
    out.push({ stamps: Number(k), expiresOn: e.expiresOn, daysLeft: exp - dayNumber(today) });
  }
  return out.sort((a, b) => a.stamps - b.stamps);
}
