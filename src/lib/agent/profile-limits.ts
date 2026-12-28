/**
 * Largos máximos de lo que se escribe en «Comportamiento» del agente. Los comparten la ruta `PUT /api/agent/profile`
 * (que rechaza lo que se pasa con 422) y la pantalla (que avisa ANTES de guardar): así un texto pegado largo no
 * falla en silencio.
 */
export const AGENT_PROFILE_LIMITS = {
  name: 60,
  tone: 500,
  instructions: 8000,
  escalationRules: 4000,
  greeting: 1000,
} as const;

export type AgentProfileTextField = keyof typeof AGENT_PROFILE_LIMITS;

/** Cómo se llama cada campo en pantalla (para decir cuál se pasó). */
export const AGENT_PROFILE_LABELS: Record<AgentProfileTextField, string> = {
  name: "Nombre del agente",
  tone: "Tono",
  instructions: "Instrucciones",
  escalationRules: "Reglas de escalado",
  greeting: "Saludo",
};

/** Los campos del conocimiento (Preguntas y respuestas, bloques de texto) que usan la misma traducción de errores. */
const KB_FIELD_LABELS: Record<string, string> = { question: "Pregunta", answer: "Respuesta", content: "Bloque de texto" };

/** Los campos que hoy se pasan de largo, con cuánto sobra (vacío = todo cabe). Cuenta caracteres, igual que el servidor. */
export function profileOverflows(
  form: Partial<Record<AgentProfileTextField, string | null | undefined>>
): { field: AgentProfileTextField; length: number; max: number }[] {
  const out: { field: AgentProfileTextField; length: number; max: number }[] = [];
  for (const field of Object.keys(AGENT_PROFILE_LIMITS) as AgentProfileTextField[]) {
    const max = AGENT_PROFILE_LIMITS[field];
    // El nombre se recorta antes de contar (el servidor hace `trim()`); el resto cuenta tal cual.
    const raw = form[field] ?? "";
    const length = field === "name" ? raw.trim().length : raw.length;
    if (length > max) out.push({ field, length, max });
  }
  return out;
}

/**
 * Traduce el rechazo técnico del servidor («instructions: String must contain at most 8000 character(s)») a algo que
 * se entiende. Si no reconoce el texto, lo deja como vino.
 */
export function friendlyProfileError(message: string): string {
  const m = /^(\w+): String must contain at most (\d+) character/.exec(message);
  if (m) {
    const label = (AGENT_PROFILE_LABELS as Record<string, string>)[m[1]!] ?? KB_FIELD_LABELS[m[1]!];
    if (label) return `«${label}» admite hasta ${Number(m[2]).toLocaleString("es")} caracteres. Acórtalo y vuelve a guardar.`;
  }
  if (/^name: String must contain at least/.test(message)) return "El nombre del agente no puede quedar vacío.";
  return message;
}

/** Largos máximos de una entrada de conocimiento (`POST /api/kb`): los usan la ruta y la pantalla. */
export const AGENT_KB_LIMITS = { question: 500, answer: 4000, content: 8000 } as const;
