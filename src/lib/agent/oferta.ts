/**
 * Agenda del agente, paso 3 — ¿una oferta guardada sigue siendo reservable? PURA (sin base): la usa `getOffers`
 * (`src/server/agenda/offers.ts`), que alimenta la reserva, la reprogramación y el mapa de huecos que ve el modelo.
 *
 * Una oferta caduca cuando:
 *  - lleva más de `OFERTA_VIGENCIA_MS` guardada (el cliente ya no recuerda lo que se le ofreció),
 *  - su horario ya pasó o cae dentro del aviso mínimo del negocio (`minNoticeHours`), o
 *  - se calculó para un servicio u oferta que hoy está desactivado, archivado o ya no es reservable.
 */

/** D5 — Vigencia de una oferta: 24 horas. */
export const OFERTA_VIGENCIA_MS = 24 * 3_600_000;

export type OfertaGuardada = {
  startUtc: string;
  /** Cuándo se guardó. */
  offeredAt: Date;
};

/** Por qué una oferta ya no sirve (`null` = sigue vigente). */
export type MotivoOfertaVencida = "antigua" | "horario_pasado" | "item_no_reservable";

export function motivoOfertaVencida(
  oferta: OfertaGuardada,
  now: Date,
  opts: { minNoticeHours?: number; itemReservable?: boolean } = {}
): MotivoOfertaVencida | null {
  if (now.getTime() - oferta.offeredAt.getTime() > OFERTA_VIGENCIA_MS) return "antigua";
  const inicio = Date.parse(oferta.startUtc);
  const minimo = now.getTime() + Math.max(0, opts.minNoticeHours ?? 0) * 3_600_000;
  if (Number.isNaN(inicio) || inicio < minimo) return "horario_pasado";
  if (opts.itemReservable === false) return "item_no_reservable";
  return null;
}

/** Un servicio u oferta se puede agendar: existe, está activo y no está archivado ni es el comodín «Otro». */
export function itemReservable(
  item: { active: boolean | null; deletedAt?: Date | null; isOther?: boolean | null } | null | undefined
): boolean {
  if (!item) return false;
  return item.active === true && !item.deletedAt && !item.isOther;
}
