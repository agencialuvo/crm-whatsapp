import type { Estrato } from "./config";
import type { MapaConversacionType, TipoFriccion } from "./esquemas";
import { anonimizarTexto } from "./anonimizar";

/**
 * Análisis de conversaciones — del conjunto de resultados por conversación al AGREGADO. PURA.
 *
 * Los conteos y las fricciones los calcula el código (no el modelo: no se confía en que cuente bien). El Reduce solo
 * recibe este agregado —nunca los chats— y redacta el estilo, el patrón de cierre y las propuestas.
 */

export type Analizada = { estrato: Estrato; mapa: MapaConversacionType };

export type Agregado = {
  analizadas: number;
  porEstrato: Record<Estrato, number>;
  resultados: Record<string, number>;
  fricciones: { tipo: TipoFriccion; conversaciones: number; ejemplos: string[] }[];
  estilo: {
    tratamiento: Record<string, number>;
    emojis: Record<string, number>;
    largo: Record<string, number>;
    saludos: string[];
    despedidas: string[];
    muletillas: { texto: string; veces: number }[];
  };
  cierre: {
    conCita: number;
    medianaMensajesHastaHorario: number | null;
    ofreceHorarios: Record<string, number>;
    datosPedidos: { dato: string; veces: number }[];
    confirmaciones: string[];
  };
};

function contar<T extends string>(xs: T[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[x] = (out[x] ?? 0) + 1;
  return out;
}

function masFrecuentes(xs: string[], n: number): { texto: string; veces: number }[] {
  const m = new Map<string, { texto: string; veces: number }>();
  for (const x of xs) {
    const k = x.trim().toLowerCase();
    if (!k) continue;
    const e = m.get(k);
    if (e) e.veces++;
    else m.set(k, { texto: x.trim(), veces: 1 });
  }
  return [...m.values()].sort((a, b) => b.veces - a.veces || a.texto.localeCompare(b.texto)).slice(0, n);
}

function mediana(ns: number[]): number | null {
  if (ns.length === 0) return null;
  const s = [...ns].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

function unicos(xs: string[], n: number): string[] {
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const x of xs.map((t) => anonimizarTexto(t.trim())).filter(Boolean)) {
    const k = x.toLowerCase();
    if (vistos.has(k)) continue;
    vistos.add(k);
    out.push(x);
    if (out.length >= n) break;
  }
  return out;
}

export function agregarMapas(analizadas: Analizada[]): Agregado {
  const porEstrato: Record<Estrato, number> = { cita: 0, traspaso: 0, abandono: 0, larga: 0 };
  for (const a of analizadas) porEstrato[a.estrato]++;

  const frics = new Map<TipoFriccion, { conv: number; ejemplos: string[] }>();
  for (const a of analizadas) {
    const tipos = new Set<TipoFriccion>();
    for (const f of a.mapa.fricciones) {
      tipos.add(f.tipo);
      const e = frics.get(f.tipo) ?? { conv: 0, ejemplos: [] };
      if (f.detalle && e.ejemplos.length < 3) e.ejemplos.push(anonimizarTexto(f.detalle));
      frics.set(f.tipo, e);
    }
    for (const t of tipos) frics.get(t)!.conv++;
  }

  const estilos = analizadas.map((a) => a.mapa.estilo);
  const cierres = analizadas.filter((a) => a.mapa.resultado === "cita_agendada" || a.estrato === "cita").map((a) => a.mapa.cierre);

  return {
    analizadas: analizadas.length,
    porEstrato,
    resultados: contar(analizadas.map((a) => a.mapa.resultado)),
    fricciones: [...frics.entries()]
      .map(([tipo, v]) => ({ tipo, conversaciones: v.conv, ejemplos: v.ejemplos }))
      .sort((a, b) => b.conversaciones - a.conversaciones || a.tipo.localeCompare(b.tipo)),
    estilo: {
      tratamiento: contar(estilos.map((e) => e.tratamiento)),
      emojis: contar(estilos.map((e) => e.emojis)),
      largo: contar(estilos.map((e) => e.largo)),
      saludos: unicos(estilos.map((e) => e.saludo), 8),
      despedidas: unicos(estilos.map((e) => e.despedida), 8),
      muletillas: masFrecuentes(estilos.flatMap((e) => e.muletillas), 8),
    },
    cierre: {
      conCita: cierres.length,
      medianaMensajesHastaHorario: mediana(cierres.map((c) => c.mensajesHastaHorario).filter((n): n is number => n !== null)),
      ofreceHorarios: contar(cierres.map((c) => c.ofreceHorarios)),
      datosPedidos: masFrecuentes(cierres.flatMap((c) => c.datosPedidos), 8).map((x) => ({ dato: x.texto, veces: x.veces })),
      confirmaciones: unicos(cierres.map((c) => c.confirmacion), 6),
    },
  };
}
