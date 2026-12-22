import {
  ANALISIS_ABANDONO_HORAS,
  ANALISIS_LARGA_MENSAJES,
  ANALISIS_MAX_CONVERSACIONES,
  ESTRATOS,
  type Estrato,
} from "./config";

/**
 * Análisis de conversaciones — QUÉ conversaciones se leen. PURA (sin base, sin modelo).
 *
 * La base trae agregados por conversación (conteos, últimas horas, cita, traspaso); aquí se decide a qué estrato
 * pertenece cada una y se reparte el tope entre los estratos de forma DETERMINISTA (misma semilla, misma muestra).
 *
 * Elegible: WhatsApp real (nunca el Laboratorio), con al menos un mensaje del cliente y uno del EQUIPO (operador o
 * eco del teléfono: no automatización, no plantilla, no IA). Esto lo filtra la consulta; `esElegible` lo documenta
 * y lo prueba.
 */

export type Candidata = {
  id: string;
  isTest: boolean;
  channel: string;
  mensajesCliente: number;
  mensajesEquipo: number;
  mensajes: number;
  tieneCita: boolean;
  traspaso: boolean;
  ultimoEntrante: Date | null;
  ultimoSaliente: Date | null;
};

export function esElegible(c: Pick<Candidata, "isTest" | "channel" | "mensajesCliente" | "mensajesEquipo">): boolean {
  return !c.isTest && c.channel === "whatsapp" && c.mensajesCliente >= 1 && c.mensajesEquipo >= 1;
}

/** Un solo estrato por conversación, en este orden de prioridad: cita > traspaso > abandono > larga. */
export function estratoDe(c: Candidata, ahora: Date): Estrato | null {
  if (c.tieneCita) return "cita";
  if (c.traspaso) return "traspaso";
  if (
    c.ultimoSaliente &&
    (!c.ultimoEntrante || c.ultimoSaliente.getTime() > c.ultimoEntrante.getTime()) &&
    ahora.getTime() - c.ultimoSaliente.getTime() >= ANALISIS_ABANDONO_HORAS * 3_600_000
  ) {
    return "abandono";
  }
  if (c.mensajes >= ANALISIS_LARGA_MENSAJES) return "larga";
  return null;
}

/** Hash FNV-1a → número de 32 bits, para ordenar de forma estable y sin depender del orden de entrada. */
function llave(semilla: string, id: string): number {
  let h = 0x811c9dc5;
  const s = `${semilla}:${id}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // mulberry32 sobre el hash: reparte mejor que el hash a secas.
  let t = (h + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export type Elegida = { id: string; estrato: Estrato };

export type ResultadoMuestreo = {
  elegidas: Elegida[];
  /** Candidatas elegibles con estrato, por estrato (antes de recortar al tope). */
  disponibles: Record<Estrato, number>;
  /** Cuántas se eligieron de cada estrato. */
  porEstrato: Record<Estrato, number>;
};

const vacio = (): Record<Estrato, number> => ({ cita: 0, traspaso: 0, abandono: 0, larga: 0 });

export function elegirMuestra(
  candidatas: Candidata[],
  opts: { semilla: string; ahora: Date; max?: number; estratos?: readonly Estrato[] }
): ResultadoMuestreo {
  // El tope duro manda sobre lo que se pida. `estratos`: de cuáles se TOMA (`disponibles` los cuenta todos).
  const max = Math.min(ANALISIS_MAX_CONVERSACIONES, Math.max(0, opts.max ?? ANALISIS_MAX_CONVERSACIONES));
  const permitidos = new Set<Estrato>(opts.estratos ?? ESTRATOS);
  const cubos = new Map<Estrato, { id: string; k: number }[]>(ESTRATOS.map((e) => [e, []]));
  const disponibles = vacio();
  for (const c of candidatas) {
    if (!esElegible(c)) continue;
    const e = estratoDe(c, opts.ahora);
    if (!e) continue;
    cubos.get(e)!.push({ id: c.id, k: llave(opts.semilla, c.id) });
    disponibles[e]++;
  }
  for (const lista of cubos.values()) lista.sort((a, b) => a.k - b.k || a.id.localeCompare(b.id));

  // Reparto equitativo por rondas: cada estrato con algo recibe un turno hasta llenar el tope.
  const tomadas = vacio();
  let restante = max;
  while (restante > 0) {
    let avanzo = false;
    for (const e of ESTRATOS) {
      if (restante === 0) break;
      if (permitidos.has(e) && tomadas[e] < cubos.get(e)!.length) {
        tomadas[e]++;
        restante--;
        avanzo = true;
      }
    }
    if (!avanzo) break;
  }
  const elegidas: Elegida[] = [];
  for (const e of ESTRATOS) for (const x of cubos.get(e)!.slice(0, tomadas[e])) elegidas.push({ id: x.id, estrato: e });
  return { elegidas, disponibles, porEstrato: tomadas };
}
