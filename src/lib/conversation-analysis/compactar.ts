import { anonimizarTexto } from "./anonimizar";
import { ANALISIS_MAX_CHARS_HILO, ANALISIS_MAX_CHARS_MENSAJE } from "./config";

/**
 * Análisis de conversaciones — de los mensajes de una conversación a un HILO compacto y seguro. PURA.
 *
 *  - Cada mensaje se etiqueta por quién lo escribió: `Cliente`, `Equipo` (persona: operador del CRM o eco del
 *    teléfono), `IA`, o `Automático` (automatización o plantilla: su contenido NO se manda, no es lenguaje del equipo).
 *  - Todo texto de un tercero se aplana a una línea, sin llaves ni signos de menor/mayor ni comillas invertidas, y
 *    se anonimiza: es DATO para el modelo, jamás instrucción.
 *  - Cada mensaje se recorta y el hilo entero respeta un presupuesto (~2.500 tokens): si se pasa, se conserva el
 *    principio y, sobre todo, el final.
 *  - Un hueco largo entre mensajes se anota («tras 5 h»): es la señal de espera y de abandono.
 */

export type Rol = "cliente" | "equipo" | "ia" | "automatico";

export type MensajeAnalizable = {
  direction: "in" | "out";
  origin: string | null;
  aiGenerated: boolean;
  type: string;
  text: string | null;
  createdAt: Date;
};

/** Quién escribió el mensaje. Las filas viejas sin origen cuentan como equipo (igual que `esRespuestaDePersona`). */
export function rolDeMensaje(m: Pick<MensajeAnalizable, "direction" | "origin" | "aiGenerated">): Rol {
  if (m.direction === "in") return "cliente";
  if (m.aiGenerated || m.origin === "ai") return "ia";
  if (m.origin === "automation" || m.origin === "template") return "automatico";
  return "equipo";
}

const ETIQUETA: Record<Rol, string> = { cliente: "Cliente", equipo: "Equipo", ia: "IA", automatico: "Automático" };

const MEDIOS: Record<string, string> = {
  image: "[imagen]",
  audio: "[audio]",
  voice: "[audio]",
  video: "[video]",
  document: "[documento]",
  sticker: "[sticker]",
  location: "[ubicación]",
  contacts: "[contacto]",
};

/** Una línea sin nada que pueda hacerse pasar por estructura o por una orden con formato. */
export function aplanar(texto: string): string {
  return texto
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[<>{}`]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function recortar(t: string, max: number): string {
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

function horas(ms: number): number {
  return Math.round(ms / 3_600_000);
}

export type HiloCompacto = { texto: string; mensajes: number; omitidos: number; rolesVistos: Record<Rol, number> };

export function compactarHilo(
  mensajes: MensajeAnalizable[],
  opts: { nombres?: string[]; maxCharsMensaje?: number; maxCharsHilo?: number } = {}
): HiloCompacto {
  const maxMsg = opts.maxCharsMensaje ?? ANALISIS_MAX_CHARS_MENSAJE;
  const maxHilo = opts.maxCharsHilo ?? ANALISIS_MAX_CHARS_HILO;
  const orden = [...mensajes].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const rolesVistos: Record<Rol, number> = { cliente: 0, equipo: 0, ia: 0, automatico: 0 };
  const lineas: string[] = [];
  let anterior: Date | null = null;
  let ultimoAuto = "";

  for (const m of orden) {
    const rol = rolDeMensaje(m);
    rolesVistos[rol]++;
    let cuerpo: string;
    if (rol === "automatico") {
      cuerpo = m.origin === "template" ? "[plantilla]" : "[mensaje automático]";
      // Un envío automático repetido no aporta: se colapsa.
      if (cuerpo === ultimoAuto && lineas.length > 0 && lineas[lineas.length - 1]!.endsWith(cuerpo)) continue;
      ultimoAuto = cuerpo;
    } else {
      const crudo = (m.text ?? "").trim();
      if (!crudo) cuerpo = MEDIOS[m.type] ?? "[adjunto]";
      else cuerpo = recortar(aplanar(anonimizarTexto(crudo, { nombres: opts.nombres })), maxMsg);
      if (!cuerpo) continue;
      ultimoAuto = "";
    }
    const hueco = anterior ? m.createdAt.getTime() - anterior.getTime() : 0;
    const marca = hueco >= 2 * 3_600_000 ? `(tras ${horas(hueco)} h) ` : "";
    lineas.push(`${marca}${ETIQUETA[rol]}: ${cuerpo}`);
    anterior = m.createdAt;
  }

  const total = lineas.reduce((s, l) => s + l.length + 1, 0);
  if (total <= maxHilo) return { texto: lineas.join("\n"), mensajes: lineas.length, omitidos: 0, rolesVistos };

  // Presupuesto: el principio (40 %) y el final (el resto); lo del medio se resume en una línea.
  const presupuestoIni = Math.floor(maxHilo * 0.4);
  const inicio: string[] = [];
  let usado = 0;
  for (const l of lineas) {
    if (usado + l.length + 1 > presupuestoIni) break;
    inicio.push(l);
    usado += l.length + 1;
  }
  const final: string[] = [];
  let usadoFinal = 0;
  const reserva = maxHilo - usado - 40;
  for (let i = lineas.length - 1; i >= inicio.length; i--) {
    const l = lineas[i]!;
    if (usadoFinal + l.length + 1 > reserva) break;
    final.unshift(l);
    usadoFinal += l.length + 1;
  }
  const omitidos = lineas.length - inicio.length - final.length;
  const texto = [...inicio, `[… ${omitidos} mensajes omitidos …]`, ...final].join("\n");
  return { texto, mensajes: lineas.length, omitidos, rolesVistos };
}
