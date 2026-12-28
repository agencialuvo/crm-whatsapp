import { ignoreKeysOfContact, isIgnoredByKeys, type ContactIdentity } from "@/lib/ignored-number";
import { MOTIVOS, type ModoEnvio, type MotivoExclusion, type ViaEnvio } from "@/lib/segments/filtros";
import { isWindowOpen } from "@/server/inbox/window";

/**
 * Segmentos (Paso 1) — ¿se le puede escribir a este contacto? Reglas PURAS: reciben lo ya leído de la base y deciden.
 *
 * Cada contacto sale con UN solo resultado: listo (y por qué vía llegaría) o excluido con UN motivo, el primero de
 * este orden: ignorado → baja → solo pruebas → sin forma de escribirle → sin permiso (solo promociones) → fuera de las 24 h → repetido.
 * Así los motivos suman exactamente los excluidos y nadie se cuenta dos veces.
 */

export type ContactoAlcance = ContactIdentity & {
  id: string;
  createdAt: Date;
  /** Marcó la baja de mensajes automáticos. */
  optedOut: boolean;
  /** Tiene un chat real de WhatsApp (no del Laboratorio). */
  tieneChatReal: boolean;
  /** Tiene chat(s) del Laboratorio. */
  tienePrueba: boolean;
  /** Su último mensaje entrante en el chat real. */
  ultimoEntrante: Date | null;
  /** Aceptó recibir mensajes de WhatsApp (`whatsapp_consent_at`). Solo importa si el contexto lo exige. */
  consintio?: boolean;
};

export type Alcance = { listo: true; via: ViaEnvio } | { listo: false; motivo: MotivoExclusion };

export type ContextoAlcance = {
  /** Llaves de `ignored_number` de WhatsApp. */
  ignoradas: ReadonlySet<string>;
  /** Llaves de TODOS los contactos de baja del negocio (aunque no entren en el segmento): su otra identidad también cuenta. */
  bajas: ReadonlySet<string>;
  ahora: Date;
  modo: ModoEnvio;
  /**
   * Paso 3 — Promociones: solo se le escribe a quien aceptó (`consintio`), o a quien lo hizo en otro registro de la MISMA
   * persona. Los seguimientos (utilidad) no lo exigen. Por defecto no se exige.
   */
  exigirConsentimiento?: boolean;
};

/** Un contacto sin chat se puede abrir con su número; con `:` la identidad no es un teléfono (`bsuid:`, `ig:`…). */
export function puedeAbrirseChat(c: Pick<ContactIdentity, "phone" | "waIdentity">): boolean {
  return (c.phone ?? "").replace(/\D/g, "").length > 0 || !(c.waIdentity ?? "").includes(":");
}

/** Las llaves bajo las que se reconoce a una persona (teléfono normalizado y BSUID): dos registros que las comparten son la misma. */
export function llavesDePersona(c: ContactIdentity): string[] {
  return ignoreKeysOfContact(c);
}

/** El orden en que se prefiere quedarse con uno de dos registros de la misma persona. */
function mejorPrimero(a: ContactoAlcance, b: ContactoAlcance): number {
  if (a.tieneChatReal !== b.tieneChatReal) return a.tieneChatReal ? -1 : 1;
  const aTel = (a.phone ?? "") !== "";
  const bTel = (b.phone ?? "") !== "";
  if (aTel !== bTel) return aTel ? -1 : 1;
  const t = a.createdAt.getTime() - b.createdAt.getTime();
  if (t !== 0) return t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Une los registros que comparten alguna llave (unión-búsqueda). Devuelve el grupo de cada contacto. */
function agruparPorPersona(contactos: readonly ContactoAlcance[]): Map<string, ContactoAlcance[]> {
  const padre = new Map<string, string>();
  const raiz = (x: string): string => {
    let r = x;
    while (padre.get(r) !== r) r = padre.get(r)!;
    let cur = x;
    while (padre.get(cur) !== r) {
      const next = padre.get(cur)!;
      padre.set(cur, r);
      cur = next;
    }
    return r;
  };
  const unir = (a: string, b: string) => {
    const ra = raiz(a);
    const rb = raiz(b);
    if (ra !== rb) padre.set(ra, rb);
  };
  for (const c of contactos) padre.set(`c:${c.id}`, `c:${c.id}`);
  const dueño = new Map<string, string>();
  for (const c of contactos) {
    for (const k of llavesDePersona(c)) {
      const previo = dueño.get(k);
      if (previo === undefined) dueño.set(k, c.id);
      else unir(`c:${previo}`, `c:${c.id}`);
    }
  }
  const grupos = new Map<string, ContactoAlcance[]>();
  for (const c of contactos) {
    const r = raiz(`c:${c.id}`);
    const lista = grupos.get(r) ?? [];
    lista.push(c);
    grupos.set(r, lista);
  }
  return grupos;
}

/**
 * Evalúa a todos los contactos de una vez. `ahora` y el modo vienen de fuera para que sea determinista.
 * Un registro repetido de la misma persona conserva al mejor (el que tiene chat, luego teléfono, luego el más antiguo)
 * y marca a los demás como repetidos; si alguno de los registros de la persona está de baja o ignorado, TODOS lo están.
 */
export function evaluarAlcance(contactos: readonly ContactoAlcance[], ctx: ContextoAlcance): Map<string, Alcance> {
  const out = new Map<string, Alcance>();
  const candidatos: ContactoAlcance[] = [];
  const via = new Map<string, ViaEnvio>();
  // Las llaves de quienes aceptaron: una persona registrada dos veces acepta por cualquiera de sus registros.
  const aceptaron = new Set<string>();
  if (ctx.exigirConsentimiento) {
    for (const c of contactos) if (c.consintio) for (const k of llavesDePersona(c)) aceptaron.add(k);
  }

  for (const c of contactos) {
    if (isIgnoredByKeys(c, ctx.ignoradas)) {
      out.set(c.id, { listo: false, motivo: "ignored" });
      continue;
    }
    if (c.optedOut || llavesDePersona(c).some((k) => ctx.bajas.has(k))) {
      out.set(c.id, { listo: false, motivo: "opted_out" });
      continue;
    }
    if (!c.tieneChatReal && c.tienePrueba) {
      out.set(c.id, { listo: false, motivo: "test_only" });
      continue;
    }
    if (!c.tieneChatReal && !puedeAbrirseChat(c)) {
      out.set(c.id, { listo: false, motivo: "unreachable" });
      continue;
    }
    if (ctx.exigirConsentimiento && !c.consintio && !llavesDePersona(c).some((k) => aceptaron.has(k))) {
      out.set(c.id, { listo: false, motivo: "no_consent" });
      continue;
    }
    if (c.tieneChatReal) {
      const abierta = isWindowOpen(c.ultimoEntrante, ctx.ahora);
      if (!abierta && ctx.modo === "libre") {
        out.set(c.id, { listo: false, motivo: "outside_window" });
        continue;
      }
      via.set(c.id, abierta ? "ventana" : "plantilla");
    } else {
      // Sin chat: solo se le puede abrir con una plantilla. En «mensaje libre» no hay conversación abierta.
      if (ctx.modo === "libre") {
        out.set(c.id, { listo: false, motivo: "outside_window" });
        continue;
      }
      via.set(c.id, "abre_chat");
    }
    candidatos.push(c);
  }

  // Los registros repetidos de una misma persona: uno solo recibe el mensaje.
  for (const grupo of agruparPorPersona(candidatos).values()) {
    grupo.sort(mejorPrimero);
    grupo.forEach((c, i) => {
      out.set(c.id, i === 0 ? { listo: true, via: via.get(c.id)! } : { listo: false, motivo: "duplicate" });
    });
  }
  return out;
}

export type ResumenAlcance = {
  coinciden: number;
  listos: number;
  excluidos: number;
  porVia: { enVentana: number; soloPlantilla: number; abreChat: number };
  porMotivo: Record<MotivoExclusion, number>;
};

export function resumirAlcance(resultados: Iterable<Alcance>): ResumenAlcance {
  const r: ResumenAlcance = {
    coinciden: 0,
    listos: 0,
    excluidos: 0,
    porVia: { enVentana: 0, soloPlantilla: 0, abreChat: 0 },
    porMotivo: Object.fromEntries(MOTIVOS.map((m) => [m, 0])) as Record<MotivoExclusion, number>,
  };
  for (const a of resultados) {
    r.coinciden++;
    if (a.listo) {
      r.listos++;
      if (a.via === "ventana") r.porVia.enVentana++;
      else if (a.via === "plantilla") r.porVia.soloPlantilla++;
      else r.porVia.abreChat++;
    } else {
      r.excluidos++;
      r.porMotivo[a.motivo]++;
    }
  }
  return r;
}

/** ¿Este resultado entra en la parte de la lista que se pide ver? */
export function coincideConVer(a: Alcance, ver: "todos" | "listos" | "excluidos" | MotivoExclusion): boolean {
  if (ver === "todos") return true;
  if (ver === "listos") return a.listo;
  if (ver === "excluidos") return !a.listo;
  return !a.listo && a.motivo === ver;
}
