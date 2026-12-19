"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Loader2, MessagesSquare, ShieldCheck, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * 049 — Laboratorio → Analizar conversaciones. Lee una muestra de chats REALES de WhatsApp (anonimizados), aprende
 * cómo atiende el equipo y propone mejoras para el agente. Todo es BORRADOR: nada se aplica sin que una persona lo
 * decida aquí, y cada corrida exige confirmar el aviso de privacidad.
 */

type Estimacion = {
  ventanaDias: number;
  maxConversaciones: number;
  minConversaciones: number;
  disponibles: Record<string, number>;
  seleccionadas: number;
  porEstrato: Record<string, number>;
  suficiente: boolean;
  tokensEstimados: { entrada: number; salida: number };
};
type RunResumen = {
  id: string;
  status: "running" | "done" | "failed";
  selected: number;
  analyzed: number;
  skipped: number;
  error: string | null;
  startedAt: string;
};
type Agregado = {
  analizadas: number;
  porEstrato: Record<string, number>;
  resultados: Record<string, number>;
  fricciones: { tipo: string; conversaciones: number; ejemplos: string[] }[];
  estilo: { saludos: string[]; despedidas: string[]; muletillas: { texto: string; veces: number }[] };
  cierre: { conCita: number; medianaMensajesHastaHorario: number | null; datosPedidos: { dato: string; veces: number }[] };
};
type Informe = {
  agregado: Agregado;
  estilo: { resumen: string; tratamiento: string; frasesTipo: string[] };
  cierre: { resumen: string; patron: string[]; diferenciasConIa: string[] };
  redaccionFallida: boolean;
};
type Propuesta = {
  id: string;
  kind: "kb_qa" | "tono" | "saludo" | "regla_escalado" | "regla_agenda";
  title: string;
  reason: string;
  evidenceCount: number;
  payload: { pregunta?: string; respuesta?: string; texto?: string };
  status: "proposed" | "applied" | "reviewed" | "dismissed";
};
type RunDetalle = RunResumen & { report: Informe | null; tokensIn: number; tokensOut: number };

const ESTRATOS: Record<string, string> = {
  cita: "Terminaron en cita",
  traspaso: "Pasaron a una persona",
  abandono: "El cliente dejó de contestar",
  larga: "Largas sin resultado",
};
const FRICCIONES: Record<string, string> = {
  precio: "Precio",
  disponibilidad: "Disponibilidad",
  pregunta_sin_respuesta: "Pregunta sin respuesta",
  espera_larga: "Espera larga",
  objecion: "Objeción",
  dato_faltante: "Dato que faltaba",
  otro: "Otro",
};
const TIPOS: Record<string, string> = {
  kb_qa: "Pregunta frecuente",
  tono: "Tono",
  saludo: "Saludo",
  regla_escalado: "Regla de escalado (sugerencia)",
  regla_agenda: "Regla de agenda (sugerencia)",
};
const ERRORES: Record<string, string> = {
  pocas_conversaciones: "No hay suficientes conversaciones reales con atención del equipo para encontrar patrones.",
  ia_no_configurada: "El proveedor de IA no está configurado o dejó de responder.",
  interrumpida: "El análisis se interrumpió (el servidor se reinició). Lánzalo de nuevo.",
  tiempo_agotado: "El análisis tardó demasiado y se canceló. Lánzalo de nuevo.",
  error_interno: "El análisis falló. Inténtalo de nuevo.",
};
const MSG_API: Record<string, string> = {
  ia_no_configurada: "Configura tu proveedor de IA en Ajustes → IA.",
  en_curso: "Ya hay un análisis en curso.",
  limite_diario: "Llegaste al máximo de análisis de las últimas 24 horas.",
  confirmacion_requerida: "Confirma el aviso de privacidad para continuar.",
  ya_decidida: "Esta propuesta ya se decidió.",
  kb_limit: "Tu base de conocimiento llegó a su límite.",
  no_aplicable: "Esta propuesta es solo una sugerencia.",
  invalido: "El texto está vacío o es demasiado largo.",
};

async function leerError(res: Response): Promise<string> {
  const j = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  return MSG_API[j?.error?.code ?? ""] ?? j?.error?.message ?? "No se pudo completar la acción";
}

const fmtFecha = (iso: string) => new Date(iso).toLocaleString("es", { dateStyle: "medium", timeStyle: "short", hourCycle: "h12" });

export function AnalisisConversacionesClient() {
  const [cargando, setCargando] = useState(true);
  const [prohibido, setProhibido] = useState(false);
  const [est, setEst] = useState<Estimacion | null>(null);
  const [runs, setRuns] = useState<RunResumen[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<{ run: RunDetalle; proposals: Propuesta[] } | null>(null);
  const [perfil, setPerfil] = useState<{ tone: string | null; greeting: string | null } | null>(null);
  const [confirmo, setConfirmo] = useState(false);
  const [lanzando, setLanzando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selRef = useRef<string | null>(null);
  selRef.current = sel;

  const cargarLista = useCallback(async () => {
    const res = await fetch("/api/analisis-conversaciones").catch(() => null);
    if (!res) return;
    if (res.status === 403) return setProhibido(true);
    if (!res.ok) return;
    const { runs: lista } = (await res.json()) as { runs: RunResumen[] };
    setRuns(lista);
    setSel((actual) => actual ?? lista[0]?.id ?? null);
  }, []);

  const cargarDetalle = useCallback(async (id: string) => {
    const res = await fetch(`/api/analisis-conversaciones/${id}`).catch(() => null);
    if (!res?.ok || selRef.current !== id) return;
    setDetalle((await res.json()) as { run: RunDetalle; proposals: Propuesta[] });
  }, []);

  useEffect(() => {
    void (async () => {
      await cargarLista();
      const e = await fetch("/api/analisis-conversaciones/estimacion").catch(() => null);
      if (e?.ok) setEst((await e.json()) as Estimacion);
      const p = await fetch("/api/agent/profile").catch(() => null);
      if (p?.ok) setPerfil(((await p.json()) as { profile: { tone: string | null; greeting: string | null } }).profile);
      setCargando(false);
    })();
  }, [cargarLista]);

  useEffect(() => {
    if (sel) void cargarDetalle(sel);
    else setDetalle(null);
  }, [sel, cargarDetalle]);

  // Mientras corre, se consulta cada 3 s (el avance y, al final, el informe).
  const corriendo = runs.some((r) => r.status === "running");
  useEffect(() => {
    if (!corriendo) return;
    const t = setInterval(() => {
      void cargarLista();
      if (selRef.current) void cargarDetalle(selRef.current);
    }, 3000);
    return () => clearInterval(t);
  }, [corriendo, cargarLista, cargarDetalle]);

  async function lanzar() {
    setError(null);
    setLanzando(true);
    const res = await fetch("/api/analisis-conversaciones", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirmar: true }),
    }).catch(() => null);
    setLanzando(false);
    if (!res) return setError("No se pudo conectar");
    if (!res.ok) return setError(await leerError(res));
    const { id } = (await res.json()) as { id: string };
    setConfirmo(false);
    setSel(id);
    await cargarLista();
  }

  async function borrar(id: string) {
    if (!window.confirm("¿Borrar este análisis y sus propuestas?")) return;
    const res = await fetch(`/api/analisis-conversaciones/${id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) return setError("No se pudo borrar");
    setSel(null);
    setDetalle(null);
    const lista = runs.filter((r) => r.id !== id);
    setRuns(lista);
    setSel(lista[0]?.id ?? null);
  }

  async function decidir(p: Propuesta, cuerpo: Record<string, unknown>): Promise<string | null> {
    const res = await fetch(`/api/analisis-conversaciones/propuestas/${p.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(cuerpo),
    }).catch(() => null);
    if (!res) return "No se pudo conectar";
    if (!res.ok) return await leerError(res);
    if (cuerpo.accion === "aplicar" && (p.kind === "tono" || p.kind === "saludo")) {
      const t = (cuerpo.texto as string | undefined) ?? p.payload.texto ?? "";
      setPerfil((prev) => (prev ? { ...prev, ...(p.kind === "tono" ? { tone: t } : { greeting: t }) } : prev));
    }
    if (selRef.current) await cargarDetalle(selRef.current);
    return null;
  }

  if (cargando) return <p className="p-6 text-sm text-muted-foreground">Cargando…</p>;
  if (prohibido) {
    return (
      <div className="p-6 text-sm text-muted-foreground">
        Solo el dueño o un administrador puede analizar las conversaciones.
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-6 sm:py-4">
        <div>
          <h2 className="flex items-center gap-2 text-[17px] font-bold tracking-tight">
            <MessagesSquare className="h-4 w-4 text-primary" /> Analizar conversaciones
          </h2>
          <p className="text-xs text-muted-foreground">
            Aprende de tus chats reales de WhatsApp y propone mejoras al agente — tú decides qué se aplica
          </p>
        </div>
        <Link href="/laboratorio" className="inline-flex items-center gap-1 text-sm text-brand-text underline underline-offset-2">
          <ArrowLeft className="h-3.5 w-3.5" /> Laboratorio
        </Link>
      </header>

      <div className="space-y-4 p-4 sm:p-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ShieldCheck className="h-4 w-4 text-primary" /> Antes de empezar: privacidad
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>
                Se leen hasta {est?.maxConversaciones ?? 40} conversaciones reales de WhatsApp de los últimos{" "}
                {est?.ventanaDias ?? 90} días.
              </li>
              <li>
                Los textos se <strong>anonimizan</strong> (teléfonos, correos, enlaces y el nombre del cliente) y se
                envían a <strong>tu proveedor de IA</strong> (Ajustes → IA). Se recortan y no se manda el contenido de las
                automatizaciones ni plantillas.
              </li>
              <li>No se guardan copias de los chats: solo el informe y las propuestas, que caducan a los 90 días y puedes borrar.</li>
              <li>No se envía ningún mensaje a clientes ni se cambia nada del agente sin que tú lo apruebes.</li>
              <li>El análisis es del equipo en conjunto: no hay ranking de personas.</li>
            </ul>
            {est && (
              <div className="rounded-md border bg-secondary/40 p-3 text-xs">
                <p className="font-medium">
                  {est.seleccionadas} conversaciones para esta corrida
                  {est.suficiente ? "" : ` (se necesitan al menos ${est.minConversaciones})`}
                </p>
                <p className="mt-1 text-muted-foreground">
                  {Object.entries(est.porEstrato)
                    .map(([k, v]) => `${ESTRATOS[k] ?? k}: ${v}`)
                    .join(" · ")}
                </p>
                <p className="mt-1 text-muted-foreground">
                  Consumo aproximado: {Math.round(est.tokensEstimados.entrada / 1000)}k tokens de entrada y{" "}
                  {Math.round(est.tokensEstimados.salida / 1000)}k de salida, con la llave de tu proveedor. Se mide aparte y
                  no gasta monedas.
                </p>
              </div>
            )}
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={confirmo}
                onChange={(e) => setConfirmo(e.target.checked)}
                disabled={corriendo}
              />
              <span>Entiendo que se enviarán fragmentos anonimizados de mis conversaciones a mi proveedor de IA.</span>
            </label>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button onClick={() => void lanzar()} disabled={!confirmo || lanzando || corriendo || (est ? !est.suficiente : false)}>
              {corriendo || lanzando ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessagesSquare className="h-4 w-4" />}
              {corriendo ? "Análisis en curso…" : "Analizar conversaciones"}
            </Button>
          </CardContent>
        </Card>

        {runs.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="kicker">Análisis</p>
            {runs.map((r) => (
              <button
                key={r.id}
                onClick={() => setSel(r.id)}
                className={`rounded-md border px-2 py-1 text-xs ${sel === r.id ? "border-brand bg-brand-tint" : "border-border-strong bg-card"}`}
              >
                {fmtFecha(r.startedAt)} ·{" "}
                {r.status === "running" ? "en curso" : r.status === "done" ? "listo" : "falló"}
              </button>
            ))}
          </div>
        )}

        {detalle && (
          <Resultado
            detalle={detalle}
            perfil={perfil}
            onDecidir={decidir}
            onBorrar={() => void borrar(detalle.run.id)}
          />
        )}
      </div>
    </div>
  );
}

function Resultado({
  detalle,
  perfil,
  onDecidir,
  onBorrar,
}: {
  detalle: { run: RunDetalle; proposals: Propuesta[] };
  perfil: { tone: string | null; greeting: string | null } | null;
  onDecidir: (p: Propuesta, cuerpo: Record<string, unknown>) => Promise<string | null>;
  onBorrar: () => void;
}) {
  const { run, proposals } = detalle;
  if (run.status === "running") {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 pt-6 text-sm">
          <Loader2 className="h-4 w-4 animate-spin" /> Analizando… {run.analyzed + run.skipped} de {run.selected} conversaciones
        </CardContent>
      </Card>
    );
  }
  if (run.status === "failed" || !run.report) {
    return (
      <Card>
        <CardContent className="space-y-2 pt-6 text-sm">
          <p>{ERRORES[run.error ?? ""] ?? "El análisis no terminó."}</p>
          <Button variant="outline" onClick={onBorrar}>
            <Trash2 className="h-4 w-4" /> Borrar
          </Button>
        </CardContent>
      </Card>
    );
  }
  const r = run.report;
  const a = r.agregado;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {a.analizadas} conversaciones analizadas{run.skipped > 0 ? ` (${run.skipped} omitidas)` : ""} ·{" "}
          {Object.entries(a.porEstrato)
            .filter(([, v]) => v > 0)
            .map(([k, v]) => `${ESTRATOS[k] ?? k}: ${v}`)
            .join(" · ")}
        </p>
        <Button variant="outline" onClick={onBorrar}>
          <Trash2 className="h-4 w-4" /> Borrar análisis
        </Button>
      </div>
      {r.redaccionFallida && (
        <p className="rounded-md border border-warning-soft bg-warning-tint p-3 text-sm text-warning-text">
          El proveedor no pudo redactar el informe; se muestran solo los datos medidos. Puedes volver a analizar.
        </p>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Cómo atiende tu equipo</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {r.estilo.resumen && <p>{r.estilo.resumen}</p>}
          {r.estilo.frasesTipo.length > 0 && (
            <ul className="list-disc pl-5 text-muted-foreground">
              {r.estilo.frasesTipo.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          )}
          {a.estilo.muletillas.length > 0 && (
            <p className="text-xs text-muted-foreground">
              Giros frecuentes: {a.estilo.muletillas.map((m) => `${m.texto} (${m.veces})`).join(", ")}
            </p>
          )}
          {a.estilo.saludos.length > 0 && (
            <p className="text-xs text-muted-foreground">Saludos: {a.estilo.saludos.join(" · ")}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Cómo cierran una cita</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {r.cierre.resumen && <p>{r.cierre.resumen}</p>}
          {r.cierre.patron.length > 0 && (
            <ol className="list-decimal pl-5 text-muted-foreground">
              {r.cierre.patron.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ol>
          )}
          {r.cierre.diferenciasConIa.length > 0 && (
            <div>
              <p className="text-xs font-medium">Diferencias con tu agente actual</p>
              <ul className="list-disc pl-5 text-muted-foreground">
                {r.cierre.diferenciasConIa.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {a.cierre.conCita} con cita
            {a.cierre.medianaMensajesHastaHorario !== null
              ? ` · mediana de ${a.cierre.medianaMensajesHastaHorario} mensajes hasta proponer horario`
              : ""}
            {a.cierre.datosPedidos.length > 0
              ? ` · piden: ${a.cierre.datosPedidos.map((d) => `${d.dato} (${d.veces})`).join(", ")}`
              : ""}
          </p>
        </CardContent>
      </Card>

      {a.fricciones.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Fricciones y abandonos</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {a.fricciones.map((f) => (
              <div key={f.tipo}>
                <p>
                  <strong>{FRICCIONES[f.tipo] ?? f.tipo}</strong> — en {f.conversaciones} de {a.analizadas} conversaciones
                </p>
                {f.ejemplos.length > 0 && <p className="text-xs text-muted-foreground">{f.ejemplos.join(" · ")}</p>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="space-y-3">
        <p className="kicker">Propuestas (borradores para que decidas)</p>
        {proposals.length === 0 && <p className="text-sm text-muted-foreground">No hay propuestas en este análisis.</p>}
        {proposals.map((p) => (
          <PropuestaCard key={p.id} p={p} total={a.analizadas} actual={perfil} onDecidir={onDecidir} />
        ))}
      </div>
    </div>
  );
}

function PropuestaCard({
  p,
  total,
  actual,
  onDecidir,
}: {
  p: Propuesta;
  total: number;
  actual: { tone: string | null; greeting: string | null } | null;
  onDecidir: (p: Propuesta, cuerpo: Record<string, unknown>) => Promise<string | null>;
}) {
  const [pregunta, setPregunta] = useState(p.payload.pregunta ?? "");
  const [respuesta, setRespuesta] = useState(p.payload.respuesta ?? "");
  const [texto, setTexto] = useState(p.payload.texto ?? "");
  const [ocupado, setOcupado] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const aplicable = p.kind === "kb_qa" || p.kind === "tono" || p.kind === "saludo";
  const abierta = p.status === "proposed";
  const valorActual = p.kind === "tono" ? actual?.tone : p.kind === "saludo" ? actual?.greeting : null;

  async function ir(cuerpo: Record<string, unknown>) {
    setErr(null);
    setOcupado(true);
    setErr(await onDecidir(p, cuerpo));
    setOcupado(false);
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{TIPOS[p.kind]}</Badge>
          <CardTitle className="text-sm">{p.title}</CardTitle>
          {!abierta && (
            <Badge variant={p.status === "applied" ? "success" : "outline"}>
              {p.status === "applied" ? "Aplicada" : p.status === "reviewed" ? "Revisada" : "Descartada"}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Se apoya en {p.evidenceCount} de {total} conversaciones{p.reason ? ` · ${p.reason}` : ""}
        </p>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {p.kind === "kb_qa" ? (
          <div className="space-y-2">
            <div>
              <Label htmlFor={`q-${p.id}`}>Pregunta</Label>
              <Input id={`q-${p.id}`} value={pregunta} maxLength={500} disabled={!abierta} onChange={(e) => setPregunta(e.target.value)} />
            </div>
            <div>
              <Label htmlFor={`a-${p.id}`}>Respuesta</Label>
              <Textarea id={`a-${p.id}`} rows={3} value={respuesta} maxLength={4000} disabled={!abierta} onChange={(e) => setRespuesta(e.target.value)} />
              {/\[COMPLETAR/.test(respuesta) && (
                <p className="mt-1 text-xs text-warning-text">Completa los datos marcados con [COMPLETAR: …] antes de aplicar.</p>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {aplicable && (
              <p className="text-xs text-muted-foreground">
                Actual: {valorActual ? `«${valorActual}»` : "(vacío)"} — al aplicar se reemplaza.
              </p>
            )}
            <Textarea rows={3} value={texto} maxLength={p.kind === "tono" ? 500 : p.kind === "saludo" ? 1000 : 1500} disabled={!abierta} onChange={(e) => setTexto(e.target.value)} />
            {!aplicable && (
              <p className="text-xs text-muted-foreground">
                Es una sugerencia: cópiala a Agente → Reglas si te sirve y márcala como revisada. No se aplica sola.
              </p>
            )}
          </div>
        )}
        {err && <p className="text-xs text-destructive">{err}</p>}
        {abierta && (
          <div className="flex flex-wrap gap-2">
            {aplicable ? (
              <Button
                disabled={ocupado || (p.kind === "kb_qa" ? !pregunta.trim() || !respuesta.trim() || /\[COMPLETAR/.test(respuesta) : !texto.trim())}
                onClick={() => void ir({ accion: "aplicar", ...(p.kind === "kb_qa" ? { pregunta, respuesta } : { texto }) })}
              >
                <Check className="h-4 w-4" /> Aplicar
              </Button>
            ) : (
              <Button disabled={ocupado} onClick={() => void ir({ accion: "revisada" })}>
                <Check className="h-4 w-4" /> Marcar como revisada
              </Button>
            )}
            <Button variant="outline" disabled={ocupado} onClick={() => void ir({ accion: "descartar" })}>
              <X className="h-4 w-4" /> Descartar
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
