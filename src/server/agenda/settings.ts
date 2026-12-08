import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { parseMeetingLink } from "@/lib/meeting-link";
import { getBrandingTimezone, saveBrandingTimezone } from "@/server/branding";
import {
  DEFAULT_CONNECTOR,
  isConnectorId,
  type ConnectorId,
} from "@/lib/agenda-connectors";
import {
  isValidInterval,
  isValidTimeZone,
  WEEKDAYS,
  type Interval,
  type WeekdayKey,
} from "@/lib/time/slots";

/**
 * 015 — La configuración de la agenda del negocio (una por organización):
 * lectura con defaults y upsert normalizado.
 */

export type WeeklyHours = Partial<Record<WeekdayKey, Interval[]>>;

export const DEFAULT_TIMEZONE = "America/Mexico_City";

/** L-V 09:00-18:00 — se ajusta en Ajustes → Agenda. */
export const DEFAULT_WEEKLY_HOURS: WeeklyHours = {
  mon: [{ start: "09:00", end: "18:00" }],
  tue: [{ start: "09:00", end: "18:00" }],
  wed: [{ start: "09:00", end: "18:00" }],
  thu: [{ start: "09:00", end: "18:00" }],
  fri: [{ start: "09:00", end: "18:00" }],
};

export type CalendarSettings = {
  weeklyHours: WeeklyHours;
  slotMinutes: number;
  bufferMinutes: number;
  minNoticeHours: number;
  maxDaysAhead: number;
  timezone: string;
  /** Cómo se entrega la reunión. */
  connector: ConnectorId;
  /** Sala fija del conector `enlace-fijo`; null ⇒ citas sin link. */
  meetingLink: string | null;
  /** Paso 3: publicar las citas en el Google Calendar conectado (aparte de Meet). Apagado por defecto. */
  googleSync: boolean;
  /** Paso 3: incluir el teléfono del cliente en el evento (privacidad: apagado por defecto). */
  googleSyncPhone: boolean;
  /** Paso 4: tener en cuenta lo ocupado en el Google Calendar conectado (como bloqueos). Apagado por defecto. */
  googleBusy: boolean;
};

/** Lo que ve una instancia recién encendida: útil sin configurar nada. */
export const DEFAULT_CALENDAR_SETTINGS: CalendarSettings = {
  weeklyHours: DEFAULT_WEEKLY_HOURS,
  slotMinutes: 30,
  bufferMinutes: 0,
  minNoticeHours: 2,
  maxDaysAhead: 7,
  timezone: DEFAULT_TIMEZONE,
  connector: DEFAULT_CONNECTOR,
  meetingLink: null,
  googleSync: false,
  googleSyncPhone: false,
  googleBusy: false,
};

export const LIMITS = {
  slotMinutes: { min: 10, max: 240 },
  bufferMinutes: { min: 0, max: 120 },
  minNoticeHours: { min: 0, max: 72 },
  maxDaysAhead: { min: 1, max: 60 },
} as const;

export async function getSettings(
  organizationId: string
): Promise<CalendarSettings> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.calendarSettings)
    .where(scoped(schema.calendarSettings.organizationId, organizationId))
    .limit(1);

  // La zona elegida en Ajustes → Negocio → Marca manda sobre la guardada aquí.
  const chosen = await getBrandingTimezone(organizationId);
  const tz = chosen && isValidTimeZone(chosen) ? chosen : null;

  const row = rows[0];
  // Sin fila: la instancia recién encendida ya es usable.
  if (!row) return tz ? { ...DEFAULT_CALENDAR_SETTINGS, timezone: tz } : DEFAULT_CALENDAR_SETTINGS;

  return {
    weeklyHours: normalizeWeeklyHours(row.weeklyHours as WeeklyHours),
    slotMinutes: row.slotMinutes,
    bufferMinutes: row.bufferMinutes,
    minNoticeHours: row.minNoticeHours,
    maxDaysAhead: row.maxDaysAhead,
    timezone: tz ?? row.timezone,
    // Un conector que ya no existe en el código (p. ej. venías de un fork) no
    // puede dejar la agenda inservible: se degrada al soberano.
    connector: isConnectorId(row.connector) ? row.connector : DEFAULT_CONNECTOR,
    meetingLink: row.meetingLink,
    googleSync: row.googleSync,
    googleSyncPhone: row.googleSyncPhone,
    googleBusy: row.googleBusy,
  };
}

export class CalendarSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalendarSettingsError";
  }
}

/**
 * Lo que llega de fuera, antes de normalizar: el horario y el conector vienen
 * sueltos porque su validación vive AQUÍ. Si el tipo estricto se exigiera en la
 * ruta, cada llamador tendría que hacer un cast — y un cast es justamente la
 * comprobación que no ocurre.
 */
export type CalendarSettingsInput = Partial<
  Omit<CalendarSettings, "weeklyHours" | "connector">
> & {
  weeklyHours?: unknown;
  connector?: string;
};

export async function upsertSettings(
  organizationId: string,
  input: CalendarSettingsInput
): Promise<CalendarSettings> {
  const current = await getSettings(organizationId);

  const timezone = input.timezone ?? current.timezone;
  // Una zona desconocida rompería el motor entero: se rechaza al guardar.
  if (!isValidTimeZone(timezone)) {
    throw new CalendarSettingsError(`Zona horaria desconocida: ${timezone}`);
  }
  // La zona es una sola para todo el negocio: si se cambia desde aquí, también queda en la marca.
  if (input.timezone !== undefined && input.timezone !== current.timezone) {
    await saveBrandingTimezone(organizationId, timezone);
  }

  const connector = input.connector ?? current.connector;
  if (!isConnectorId(connector)) {
    throw new CalendarSettingsError(`Conector desconocido: ${connector}`);
  }

  const next: CalendarSettings = {
    weeklyHours: normalizeWeeklyHours(
      input.weeklyHours !== undefined ? input.weeklyHours : current.weeklyHours
    ),
    slotMinutes: clampInt(
      input.slotMinutes ?? current.slotMinutes,
      LIMITS.slotMinutes.min,
      LIMITS.slotMinutes.max
    ),
    bufferMinutes: clampInt(
      input.bufferMinutes ?? current.bufferMinutes,
      LIMITS.bufferMinutes.min,
      LIMITS.bufferMinutes.max
    ),
    minNoticeHours: clampInt(
      input.minNoticeHours ?? current.minNoticeHours,
      LIMITS.minNoticeHours.min,
      LIMITS.minNoticeHours.max
    ),
    maxDaysAhead: clampInt(
      input.maxDaysAhead ?? current.maxDaysAhead,
      LIMITS.maxDaysAhead.min,
      LIMITS.maxDaysAhead.max
    ),
    timezone,
    connector,
    meetingLink: checkedLink(input.meetingLink, current.meetingLink),
    googleSync: input.googleSync ?? current.googleSync,
    googleSyncPhone: input.googleSyncPhone ?? current.googleSyncPhone,
    googleBusy: input.googleBusy ?? current.googleBusy,
  };

  const db = getDb();
  const values = {
    weeklyHours: next.weeklyHours,
    slotMinutes: next.slotMinutes,
    bufferMinutes: next.bufferMinutes,
    minNoticeHours: next.minNoticeHours,
    maxDaysAhead: next.maxDaysAhead,
    timezone: next.timezone,
    connector: next.connector,
    meetingLink: next.meetingLink,
    googleSync: next.googleSync,
    googleSyncPhone: next.googleSyncPhone,
    googleBusy: next.googleBusy,
  };
  await db
    .insert(schema.calendarSettings)
    .values({
      id: newId("calendarSettings"),
      organizationId,
      ...values,
    })
    .onConflictDoUpdate({
      target: schema.calendarSettings.organizationId,
      set: { ...values, updatedAt: new Date() },
    });

  return next;
}

/**
 * Descarta intervalos inválidos y días vacíos (día cerrado) y ordena por hora
 * de inicio. Se prefiere limpiar a rechazar: un día mal escrito no debe tumbar
 * el guardado completo del horario.
 */
export function normalizeWeeklyHours(input: unknown): WeeklyHours {
  const out: WeeklyHours = {};
  if (typeof input !== "object" || input === null) return out;
  const source = input as Record<string, unknown>;
  for (const day of WEEKDAYS) {
    const intervals = source[day];
    if (!Array.isArray(intervals)) continue;
    const valid = intervals
      .filter(isValidInterval)
      .sort((a, b) => a.start.localeCompare(b.start));
    if (valid.length > 0) out[day] = valid;
  }
  return out;
}

/**
 * El enlace de la sala fija. Vacío ⇒ null (el campo es opcional de verdad). Lo que se escribe tiene que ser una
 * dirección web válida (https://…): un correo o un texto suelto se rechaza en vez de guardarse y mandarse luego al
 * cliente como «Enlace:». Lo que ya estaba guardado y no se toca se conserva tal cual.
 */
function checkedLink(incoming: string | null | undefined, current: string | null): string | null {
  if (incoming === undefined) return current;
  const trimmed = (incoming ?? "").trim();
  if (trimmed.length === 0) return null;
  // La pantalla reenvía el valor actual en cada guardado: un valor heredado no bloquea el resto de los ajustes.
  if (current !== null && trimmed === current.trim()) return current;
  const valid = parseMeetingLink(trimmed);
  if (!valid) {
    throw new CalendarSettingsError(
      "El enlace de la reunión debe ser una dirección web válida, por ejemplo https://meet.google.com/abc-defg-hij (no un correo ni un texto suelto)."
    );
  }
  return valid;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}
