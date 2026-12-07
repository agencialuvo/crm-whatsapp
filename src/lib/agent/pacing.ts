import { z } from "zod";

/**
 * 0106 — Ritmo de respuesta del agente por negocio. PURO (sin base): lo comparten el servidor, la pantalla y las
 * pruebas.
 *
 * Cada negocio puede fijar en `agent_profile` cuánto esperar a que el cliente termine su ráfaga, la pausa entre los
 * mensajes de una respuesta partida y si se muestra «escribiendo…». Lo que no fijó (`null`) cae al entorno
 * (`AGENT_COALESCE_MS`, `AGENT_PART_PAUSE_MS`, `AGENT_TYPING_INDICATOR`), cuyos valores por defecto son el
 * comportamiento de siempre: 6 s de agrupación, sin pausa y sin indicador.
 */

/** Rangos admitidos. Son los mismos `check` de `agent_profile` en la base. */
export const AGENT_PACING_LIMITS = {
  replyCoalesceMs: { min: 0, max: 20_000 },
  replyPartPauseMs: { min: 0, max: 5_000 },
} as const;

const ms = (l: { min: number; max: number }, what: string) =>
  z
    .number()
    .int()
    .min(l.min, `${what}: mínimo ${l.min} ms.`)
    .max(l.max, `${what}: máximo ${l.max} ms.`);

/** Lo que el negocio guarda. `null` = usar el valor del entorno; ausente = no se cambia. */
export const agentPacingSchema = z
  .object({
    replyCoalesceMs: ms(AGENT_PACING_LIMITS.replyCoalesceMs, "Espera antes de responder").nullable(),
    replyPartPauseMs: ms(AGENT_PACING_LIMITS.replyPartPauseMs, "Pausa entre mensajes").nullable(),
    typingIndicator: z.boolean().nullable(),
  })
  .partial();
export type AgentPacingInput = z.infer<typeof agentPacingSchema>;

/** El ritmo ya resuelto: lo que de verdad se usa en el turno. */
export type AgentPacing = {
  coalesceMs: number;
  partPauseMs: number;
  typingIndicator: boolean;
};

/** Las columnas de `agent_profile` que importan aquí (o nada, si el negocio aún no tiene perfil). */
export type AgentPacingProfile = {
  replyCoalesceMs?: number | null;
  replyPartPauseMs?: number | null;
  typingIndicator?: boolean | null;
} | null;

/** Lo que se lee del entorno (`getEnv()`): basta con estas tres claves. */
export type AgentPacingEnv = {
  AGENT_COALESCE_MS: number;
  AGENT_PART_PAUSE_MS?: number;
  AGENT_TYPING_INDICATOR?: string | boolean;
};

/** Una variable de entorno de sí/no: `true`, `1`, `on`, `yes` o `si` encienden; lo demás (o nada) apaga. */
export function envFlagOn(value: string | boolean | undefined): boolean {
  if (typeof value === "boolean") return value;
  return ["true", "1", "on", "yes", "si", "sí"].includes((value ?? "").trim().toLowerCase());
}

function inRange(value: number | null | undefined, l: { min: number; max: number }): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= l.min && value <= l.max;
}

/**
 * El ritmo de este negocio: lo que fijó en su perfil y, para lo que no fijó (o no tiene perfil), el entorno. Un valor
 * guardado fuera de rango (no debería: la base lo impide) también cae al entorno en vez de usarse.
 */
export function resolveAgentPacing(profile: AgentPacingProfile | undefined, env: AgentPacingEnv): AgentPacing {
  const coalesce = profile?.replyCoalesceMs;
  const pause = profile?.replyPartPauseMs;
  const typing = profile?.typingIndicator;
  return {
    coalesceMs: inRange(coalesce, AGENT_PACING_LIMITS.replyCoalesceMs) ? coalesce : Math.max(0, env.AGENT_COALESCE_MS),
    partPauseMs: inRange(pause, AGENT_PACING_LIMITS.replyPartPauseMs)
      ? pause
      : Math.max(0, env.AGENT_PART_PAUSE_MS ?? 0),
    typingIndicator: typeof typing === "boolean" ? typing : envFlagOn(env.AGENT_TYPING_INDICATOR),
  };
}

/** Espera real (la que usa el pipeline); las pruebas inyectan otra. */
export const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * El ritmo entre los mensajes de UN turno: antes de cada envío, salvo el primero, espera `pauseMs`. Así la pausa va
 * entre las partes de una respuesta partida y entre el texto y los medios, nunca antes del primer mensaje. En el
 * Laboratorio (`skip`) no se espera: sus corridas no deben alargarse.
 *
 * A4 — `revisar` (opcional) pregunta si el turno sigue vigente (una persona contestó, se traspasó, el número pasó a
 * ignorado…). Se consulta solo ANTES de un envío que no es el primero y justo después de dormir una pausa real; con
 * `revisarSiempre` (los medios de una galería, que tardan aunque no haya pausa) también sin pausa. Nunca antes del
 * primer envío —ya lo cubre la revalidación previa al envío— ni en el Laboratorio. Si `revisar` dice que no (o
 * lanza: mejor callar que hablar encima de una persona), el pacer devuelve `false` y desde ahí TODO envío
 * siguiente también: quien llama corta y no manda lo que falte.
 */
export function createPacer(
  pauseMs: number,
  opts: { skip?: boolean; sleep?: (ms: number) => Promise<void>; revisar?: () => Promise<boolean> } = {}
) {
  const sleep = opts.sleep ?? sleepMs;
  let sent = 0;
  let cortado = false;
  /** `true` = enviar; `false` = el turno ya no está vigente, no enviar. */
  return async function beforeSend(o: { revisarSiempre?: boolean } = {}): Promise<boolean> {
    if (cortado) return false;
    if (!opts.skip && sent > 0) {
      const dormido = pauseMs > 0;
      if (dormido) await sleep(pauseMs);
      if (opts.revisar && (dormido || o.revisarSiempre)) {
        let vigente = false;
        try {
          vigente = await opts.revisar();
        } catch {
          vigente = false;
        }
        if (!vigente) {
          cortado = true;
          return false;
        }
      }
    }
    sent += 1;
    return true;
  };
}
export type Pacer = ReturnType<typeof createPacer>;

/** Paso de la pantalla de ritmo: medio segundo. */
export const PACING_STEP_MS = 500;

/** Milisegundos guardados → segundos para mostrar, redondeados al medio segundo (1250 → 1.5). */
export function msToSeconds(ms: number): number {
  return Math.round(ms / PACING_STEP_MS) * (PACING_STEP_MS / 1000);
}

/**
 * Segundos que escribe la persona → milisegundos para guardar, redondeados al medio segundo y nunca negativos
 * (1.3 → 1500; 0.2 → 0). `NaN` si no es un número: la validación (`agentPacingSchema`) lo rechaza.
 */
export function secondsToMs(seconds: number): number {
  if (!Number.isFinite(seconds)) return Number.NaN;
  return Math.max(0, Math.round((seconds * 1000) / PACING_STEP_MS) * PACING_STEP_MS);
}
