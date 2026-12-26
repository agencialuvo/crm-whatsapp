import { DATE_VARIABLES } from "@/lib/automation-dates";
import { VAR_KEY_PATTERN } from "@/lib/automation";

/**
 * Automatizaciones — catálogo ÚNICO de variables que el usuario puede insertar en un mensaje, una leyenda, una nota o el
 * valor de una plantilla. PURO (sin React ni base): lo usan el selector «Insertar variable» y las pruebas.
 *
 * Qué variable existe y qué significa lo decide `renderVars` (`src/lib/automation.ts`); aquí solo se DESCRIBEN, en español,
 * con el disparador donde traen dato (con otro disparador saldrían vacías: el selector no las ofrece). `{{name}}` sigue
 * funcionando en el motor como alias, pero la pantalla solo muestra `{{nombre}}`.
 */

export type VarGroupId = "contacto" | "cita" | "fechas" | "fidelidad" | "venta" | "cumpleanos" | "recompra";

export const VAR_GROUP_LABELS: Record<VarGroupId, string> = {
  contacto: "Contacto",
  cita: "Cita y servicio",
  fechas: "Fechas",
  fidelidad: "Fidelidad",
  venta: "Venta",
  cumpleanos: "Cumpleaños y cierre de mes",
  recompra: "Recompra",
};

export type SystemVariable = {
  /** Lo que se inserta, con llaves: `{{nombre}}`. */
  token: string;
  label: string;
  description: string;
  group: VarGroupId;
  /** Disparadores donde trae dato. Ausente = en cualquiera. */
  triggers?: readonly string[];
};

const BOOKING = ["booking_reminder", "booking_created", "booking_confirmed", "booking_no_show", "booking_completed"] as const;
const LOYALTY = ["loyalty_reward_unlocked", "loyalty_stamp_earned", "loyalty_reward_redeemed", "loyalty_reward_expiring"] as const;
const LOYALTY_EXPIRY = ["loyalty_reward_unlocked", "loyalty_stamp_earned", "loyalty_reward_expiring"] as const;

/** Las variables de fecha vienen de `automation-dates.ts` (mismas claves y textos): una sola fuente. */
const DATE_ITEMS: SystemVariable[] = DATE_VARIABLES.map((d) => ({
  token: d.key,
  label: d.key.replace(/[{}]/g, ""),
  description: d.label,
  group: "fechas" as const,
}));

export const SYSTEM_VARIABLES: readonly SystemVariable[] = [
  { token: "{{nombre}}", label: "Nombre", description: "El nombre del cliente", group: "contacto" },
  { token: "{{fecha}}", label: "Fecha de la cita", description: "El día de la cita, en la zona de tu negocio", group: "cita", triggers: BOOKING },
  { token: "{{hora}}", label: "Hora de la cita", description: "La hora de la cita", group: "cita", triggers: BOOKING },
  {
    token: "{{servicio}}",
    label: "Servicio",
    description: "El servicio de la cita, de la venta o del anuncio",
    group: "cita",
    triggers: [...BOOKING, "ad_referral", "sale_completed"],
  },
  { token: "{{evento}}", label: "Evento reservado", description: "El nombre del evento que reservó por enlace", group: "cita", triggers: BOOKING },
  { token: "{{modalidad}}", label: "Modalidad", description: "Presencial, videollamada o llamada (citas por enlace)", group: "cita", triggers: BOOKING },
  { token: "{{lugar}}", label: "Lugar", description: "La sede o el teléfono del evento (citas por enlace)", group: "cita", triggers: BOOKING },
  { token: "{{enlace_reunion}}", label: "Enlace de la reunión", description: "El enlace de la videollamada, si ya existe (citas por enlace)", group: "cita", triggers: BOOKING },
  { token: "{{profesional}}", label: "Profesional", description: "Quién atiende la cita (citas por enlace)", group: "cita", triggers: BOOKING },
  { token: "{{enlace_gestion}}", label: "Enlace para reprogramar o cancelar", description: "La página donde el cliente ve, mueve o cancela su cita", group: "cita", triggers: BOOKING },
  { token: "{{respuestas}}", label: "Respuestas del formulario", description: "Lo que contestó al reservar, una línea por pregunta", group: "cita", triggers: BOOKING },
  ...DATE_ITEMS,
  { token: "{{premio}}", label: "Premio", description: "El premio de la tarjeta de fidelidad", group: "fidelidad", triggers: LOYALTY },
  { token: "{{descuento}}", label: "Descuento", description: "El % del premio (solo el número, sin «%»)", group: "fidelidad", triggers: LOYALTY },
  { token: "{{sellos}}", label: "Sellos", description: "Los sellos que lleva o que activaron el premio", group: "fidelidad", triggers: LOYALTY },
  { token: "{{faltan}}", label: "Sellos que faltan", description: "Cuántos sellos faltan para el próximo premio", group: "fidelidad", triggers: LOYALTY },
  { token: "{{proximo_premio}}", label: "Próximo premio", description: "El nombre del siguiente premio", group: "fidelidad", triggers: LOYALTY },
  { token: "{{vence}}", label: "Vence el", description: "El día en que vence el premio («24 de diciembre»)", group: "fidelidad", triggers: LOYALTY_EXPIRY },
  { token: "{{dias_para_vencer}}", label: "Días para vencer", description: "Cuántos días le quedan al premio", group: "fidelidad", triggers: LOYALTY_EXPIRY },
  { token: "{{monto}}", label: "Monto cobrado", description: "El total de la venta, sin símbolo de moneda", group: "venta", triggers: ["sale_completed"] },
  { token: "{{cierre_mes}}", label: "Cierre de mes", description: "El último día del mes («31 de diciembre»)", group: "cumpleanos" },
  { token: "{{vigencia}}", label: "Vigencia del beneficio", description: "Último día del mes del cumpleaños («31 de enero»), con el margen del flujo si lo activaste", group: "cumpleanos", triggers: ["birthday", "manual"] },
  { token: "{{vigencia_iso}}", label: "Vigencia (AAAA-MM-DD)", description: "La misma fecha como 2027-01-31, para guardarla o comparar", group: "cumpleanos", triggers: ["birthday"] },
  { token: "{{beneficio}}", label: "Beneficio", description: "El beneficio del rescate de cumpleaños", group: "cumpleanos", triggers: ["manual"] },
  { token: "{{plazo}}", label: "Plazo", description: "«quedan 5 días» o «hoy es el último día»", group: "cumpleanos", triggers: ["manual"] },
  { token: "{{cumple}}", label: "Día del cumpleaños", description: "El día del cumpleaños del cliente", group: "cumpleanos", triggers: ["manual"] },
  { token: "{{dias_restantes}}", label: "Días restantes", description: "Cuántos días quedan del plazo", group: "cumpleanos", triggers: ["manual"] },
  { token: "{{dias_sin_venir}}", label: "Días sin venir", description: "Cuántos días lleva sin venir el cliente", group: "recompra", triggers: ["manual"] },
  { token: "{{ciclo}}", label: "Ciclo", description: "Cada cuántos días suele volver", group: "recompra", triggers: ["manual"] },
  { token: "{{ultima_visita}}", label: "Última visita", description: "El día de su última visita", group: "recompra", triggers: ["manual"] },
];

const GROUP_ORDER: readonly VarGroupId[] = ["contacto", "cita", "fechas", "fidelidad", "venta", "cumpleanos", "recompra"];

export type SystemVariableGroup = { group: VarGroupId; label: string; items: SystemVariable[] };

/** Las variables que tienen dato con ese disparador, agrupadas y en orden. Las de fecha y el nombre valen con cualquiera. */
export function systemVariablesFor(triggerType: string): SystemVariableGroup[] {
  const out: SystemVariableGroup[] = [];
  for (const group of GROUP_ORDER) {
    const items = SYSTEM_VARIABLES.filter((v) => v.group === group && (!v.triggers || v.triggers.includes(triggerType)));
    if (items.length > 0) out.push({ group, label: VAR_GROUP_LABELS[group], items });
  }
  return out;
}

/* ─── Variables propias (pasos «Establecer variable») ─── */

/** Lo mínimo de un paso para leer sus variables: sirve igual al Modo Simple (StepDto) y al lienzo (nodo). */
export type VarStepLike = { id: string; stepType: string; config: Record<string, unknown> | null | undefined };

export type CustomVar = {
  /** La clave: `plan_contratado`. */
  key: string;
  /** Lo que ve el usuario: «Plan contratado» (el nombre del paso) o, sin él, la clave. */
  label: string;
  /** Lo que se inserta: `{{vars.plan_contratado}}`. */
  token: string;
};

/**
 * Las variables que fijan estos pasos `set_var`, en el orden recibido. Si dos pasos fijan la misma clave queda UNA (la
 * última, que es la que vale al ejecutar) con su etiqueta. Una clave inválida se ignora: el servidor no la guardaría.
 */
export function customVarsFrom(steps: readonly VarStepLike[]): CustomVar[] {
  const byKey = new Map<string, CustomVar>();
  for (const s of steps) {
    if (s.stepType !== "set_var") continue;
    const key = typeof s.config?.key === "string" ? s.config.key.trim().toLowerCase() : "";
    if (!VAR_KEY_PATTERN.test(key)) continue;
    const name = typeof s.config?.name === "string" ? s.config.name.trim() : "";
    byKey.delete(key);
    byKey.set(key, { key, label: name || key, token: `{{vars.${key}}}` });
  }
  return [...byKey.values()];
}

/** Modo Simple: los pasos que corren ANTES de `currentId`. Con `null` (paso nuevo) o un id desconocido, todos. */
export function stepsBefore<T extends { id: string }>(ordered: readonly T[], currentId: string | null): T[] {
  if (currentId === null) return [...ordered];
  const at = ordered.findIndex((s) => s.id === currentId);
  return at < 0 ? [...ordered] : ordered.slice(0, at);
}

/** Lienzo: los bloques desde los que se llega a `nodeId` siguiendo las conexiones hacia atrás. Nunca incluye a `nodeId`. */
export function ancestorIds(edges: readonly { source: string; target: string }[], nodeId: string): Set<string> {
  const incoming = new Map<string, string[]>();
  for (const e of edges) incoming.set(e.target, [...(incoming.get(e.target) ?? []), e.source]);
  const seen = new Set<string>();
  const queue = [nodeId];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    for (const src of incoming.get(cur) ?? []) {
      if (src === nodeId || seen.has(src)) continue;
      seen.add(src);
      queue.push(src);
    }
  }
  return seen;
}

/* ─── Clave a partir de una etiqueta legible ─── */

/**
 * «Plan contratado» → `plan_contratado`. Quita tildes y símbolos, usa `_` entre palabras, empieza con letra y cabe en 32
 * (el patrón de `VAR_KEY_PATTERN`). Una etiqueta sin letras ni números da `""`: el formulario pide una clave a mano.
 */
export function slugifyVarKey(label: string): string {
  let s = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!s) return "";
  if (!/^[a-z]/.test(s)) s = `v_${s}`;
  s = s.slice(0, 32).replace(/_+$/g, "");
  return VAR_KEY_PATTERN.test(s) ? s : "";
}

/* ─── Insertar en la posición del cursor ─── */

export type InsertResult = { value: string; caret: number; inserted: boolean };

/**
 * Inserta `token` reemplazando la selección `[start, end)`. Si el resultado pasa de `maxLength`, no cambia nada
 * (`inserted: false`): cortar un `{{…}}` a la mitad dejaría un texto roto.
 */
export function insertAtCursor(value: string, start: number, end: number, token: string, maxLength?: number): InsertResult {
  const a = Math.max(0, Math.min(start, value.length));
  const b = Math.max(a, Math.min(end, value.length));
  const next = value.slice(0, a) + token + value.slice(b);
  if (maxLength !== undefined && next.length > maxLength) return { value, caret: a, inserted: false };
  return { value: next, caret: a + token.length, inserted: true };
}

/* ─── Variables propias que nadie fijó ─── */

const VARS_REF = /\{\{\s*vars\.([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Las claves `{{vars.x}}` que usa el texto, en minúsculas y sin repetir. */
export function referencedVarKeys(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(VARS_REF)) out.add(m[1]!.toLowerCase());
  return [...out];
}

/**
 * Las `{{vars.x}}` de estos textos que NINGUNA variable conocida define. Es solo un aviso: la variable puede venir de un
 * paso «Código JavaScript» (que no se puede analizar) o de un paso que aún no se ha agregado.
 */
export function undefinedVarRefs(texts: readonly string[], known: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  for (const t of texts) for (const k of referencedVarKeys(t)) if (!known.has(k)) out.add(k);
  return [...out];
}
