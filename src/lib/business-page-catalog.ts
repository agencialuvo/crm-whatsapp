/**
 * Página de negocio (Etapa 2) — las opciones rápidas de «Normas de salud y seguridad» y «Comodidades». Solo ids y
 * textos (sin React): el ícono de cada una vive en el componente, así esto se comparte con el servidor y las pruebas.
 * Lo que el negocio escribe a mano va aparte (`custom`) y se pinta como texto plano.
 */
export const HEALTH_OPTIONS = {
  disinfection: "Desinfección de herramientas y superficies",
  handwash: "Lavado o desinfección de manos antes de cada servicio",
  single_use: "Material de un solo uso",
  masks: "Uso de mascarilla por el equipo",
  ventilation: "Espacios ventilados",
  capacity: "Aforo controlado",
  temperature: "Control de temperatura al ingresar",
  sanitizer: "Alcohol en gel disponible",
} as const;

export const AMENITY_OPTIONS = {
  wifi: "Wi-Fi gratis",
  parking: "Estacionamiento",
  accessible: "Acceso para personas con movilidad reducida",
  ac: "Aire acondicionado",
  drinks: "Café, té o bebidas",
  kids: "Apto para niños",
  pets: "Admite mascotas",
  cards: "Pago con tarjeta",
  waiting: "Sala de espera cómoda",
  tv: "Televisión",
  music: "Música ambiental",
  restroom: "Baño disponible",
} as const;

export type HealthKey = keyof typeof HEALTH_OPTIONS;
export type AmenityKey = keyof typeof AMENITY_OPTIONS;

/** Lo que se guarda: ids de las opciones rápidas + textos propios. */
export type Checklist = { keys: string[]; custom: string[] };
export const EMPTY_CHECKLIST: Checklist = { keys: [], custom: [] };

export const CHECKLIST_LIMITS = { custom: 12, customLength: 100 } as const;

/** Un elemento listo para el público: `key` solo si es una opción rápida (para su ícono). */
export type ChecklistItem = { key: string | null; label: string };

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Limpia lo guardado: solo ids conocidos y sin repetir, textos recortados, sin vacíos ni duplicados. */
export function cleanChecklist(input: Partial<Checklist> | null | undefined, options: Record<string, string>): Checklist {
  const keys = [...new Set((input?.keys ?? []).filter((k) => k in options))];
  const seen = new Set<string>();
  const custom: string[] = [];
  for (const raw of input?.custom ?? []) {
    const t = norm(String(raw)).slice(0, CHECKLIST_LIMITS.customLength);
    const f = t.toLowerCase();
    if (!t || seen.has(f)) continue;
    seen.add(f);
    custom.push(t);
  }
  return { keys, custom: custom.slice(0, CHECKLIST_LIMITS.custom) };
}

/** Las opciones rápidas (en el orden del catálogo) y luego las propias. */
export function checklistItems(list: Checklist, options: Record<string, string>): ChecklistItem[] {
  const picked = new Set(list.keys);
  return [
    ...Object.keys(options).filter((k) => picked.has(k)).map((k) => ({ key: k, label: options[k]! })),
    ...list.custom.map((label) => ({ key: null, label })),
  ];
}

/** Problema de un checklist ya recibido (`null` = bien). */
export function checklistIssue(list: Checklist, options: Record<string, string>, label: string): string | null {
  if (list.keys.some((k) => !(k in options))) return `${label}: hay una opción desconocida.`;
  if (list.custom.length > CHECKLIST_LIMITS.custom) return `${label}: máximo ${CHECKLIST_LIMITS.custom} ítems propios.`;
  if (list.custom.some((c) => c.length > CHECKLIST_LIMITS.customLength)) return `${label}: cada ítem admite hasta ${CHECKLIST_LIMITS.customLength} caracteres.`;
  return null;
}
