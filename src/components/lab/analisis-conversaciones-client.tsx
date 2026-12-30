"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { HeaderTools } from "@/components/header-tools";
import Link from "next/link";
import { ArrowLeft, Loader2, MessagesSquare, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ETIQUETA_ESTRATO } from "@/lib/conversation-analysis/ui";
import { AnalisisLanzador } from "./analisis-lanzador";
import { Propuestas } from "./analisis-propuestas";
import { ERRORES, FRICCIONES, fmtFecha, leerError, type Propuesta, type RunDetalle, type RunResumen } from "./analisis-tipos";

/**
 * 049 — Laboratorio → Analizar conversaciones. Lee una muestra de chats REALES de WhatsApp (o de archivos exportados,
 * en memoria), anonimizados, aprende cómo atiende el equipo y propone mejoras para el agente. Todo es BORRADOR: nada se
 * aplica sin que una persona lo decida aquí (y lo aplicado se puede revertir), y cada corrida exige confirmar el aviso
 * de privacidad. Esta pantalla nunca muestra el texto de una conversación.
 */

const etiquetaEstrato = (k: string) => (ETIQUETA_ESTRATO as Record<string, string>)[k] ?? k;

export function AnalisisConversacionesClient() {
  const [cargando, setCargando] = useState(true);
  const [prohibido, setProhibido] = useState(false);
  const [runs, setRuns] = useState<RunResumen[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<{ run: RunDetalle; proposals: Propuesta[] } | null>(null);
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

  async function alLanzar(id: string) {
    setError(null);
    setSel(id);
    await cargarLista();
    await cargarDetalle(id);
  }

  async function borrar(id: string) {
    if (!window.confirm("¿Borrar este análisis y sus propuestas? Lo que ya aplicaste al agente se queda como está.")) return;
    const res = await fetch(`/api/analisis-conversaciones/${id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) return setError("No se pudo borrar");
    setError(null);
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
    // Ya decidida desde otra pestaña: se recarga para mostrar el estado real.
    if (!res.ok) {
      const msg = await leerError(res);
      if (res.status === 409 && selRef.current) await cargarDetalle(selRef.current);
      return msg;
    }
    if (selRef.current) await cargarDetalle(selRef.current);
    return null;
  }

  async function revertir(p: Propuesta): Promise<string | null> {
    const res = await fetch(`/api/analisis-conversaciones/propuestas/${p.id}/revertir`, { method: "POST" }).catch(() => null);
    if (!res) return "No se pudo conectar";
    if (!res.ok) {
      const msg = await leerError(res);
      // `cambio_posterior`: el valor cambió; se recarga para que la tarjeta muestre que ya no es revertible.
      if (res.status === 409 && selRef.current) await cargarDetalle(selRef.current);
      return msg;
    }
    if (selRef.current) await cargarDetalle(selRef.current);
    return null;
  }

  if (cargando) return <p className="p-6 text-sm text-muted-foreground">Cargando…</p>;
  if (prohibido) {
    return <div className="p-6 text-sm text-muted-foreground">Solo el dueño o un administrador puede analizar las conversaciones.</div>;
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-6 sm:py-4">
        <div>
          <h2 className="flex items-center gap-2 text-[17px] font-bold tracking-tight">
            <MessagesSquare className="h-4 w-4 text-primary" /> Analizar conversaciones
          </h2>
          <p className="text-xs text-muted-foreground">Aprende de tus chats reales de WhatsApp y propone mejoras al agente — tú decides qué se aplica</p>
        </div>
        <Link href="/laboratorio" className="inline-flex min-h-9 items-center gap-1 text-sm text-brand-text underline underline-offset-2">
          <ArrowLeft className="h-3.5 w-3.5" /> Laboratorio
        </Link>
        <HeaderTools />
      </header>

      <div className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
        <AnalisisLanzador corriendo={corriendo} onLanzado={alLanzar} />
        {error && <p className="text-sm text-destructive">{error}</p>}

        {runs.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="kicker">Análisis</p>
            {runs.map((r) => (
              <button
                key={r.id}
                onClick={() => setSel(r.id)}
                aria-pressed={sel === r.id}
                className={`min-h-9 rounded-md border px-2 py-1 text-xs ${sel === r.id ? "border-brand bg-brand-tint" : "border-border-strong bg-card"}`}
              >
                {fmtFecha(r.startedAt)} · {r.status === "running" ? "en curso" : r.status === "done" ? "listo" : "falló"}
              </button>
            ))}
          </div>
        )}

        {detalle && <Resultado detalle={detalle} onDecidir={decidir} onRevertir={revertir} onBorrar={() => void borrar(detalle.run.id)} />}
      </div>
    </div>
  );
}

function Resultado({
  detalle,
  onDecidir,
  onRevertir,
  onBorrar,
}: {
  detalle: { run: RunDetalle; proposals: Propuesta[] };
  onDecidir: (p: Propuesta, cuerpo: Record<string, unknown>) => Promise<string | null>;
  onRevertir: (p: Propuesta) => Promise<string | null>;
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
  const ex = run.strata?.excluidasIgnoradas ?? 0;
  const desdeArchivos = run.strata?.fuente === "exportacion";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            {a.analizadas} conversaciones analizadas{run.skipped > 0 ? ` (${run.skipped} omitidas)` : ""}
            {desdeArchivos ? " · desde archivos exportados" : ""} ·{" "}
            {Object.entries(a.porEstrato)
              .filter(([, v]) => v > 0)
              .map(([k, v]) => `${etiquetaEstrato(k)}: ${v}`)
              .join(" · ")}
          </p>
          <p className="text-xs">
            {ex} chat{ex === 1 ? "" : "s"} excluido{ex === 1 ? "" : "s"} por tus números ignorados ·{" "}
            {Math.round((run.tokensIn + run.tokensOut) / 1000)}k tokens usados
          </p>
        </div>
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
            <p className="text-xs text-muted-foreground">Giros frecuentes: {a.estilo.muletillas.map((m) => `${m.texto} (${m.veces})`).join(", ")}</p>
          )}
          {a.estilo.saludos.length > 0 && <p className="text-xs text-muted-foreground">Saludos: {a.estilo.saludos.join(" · ")}</p>}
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
            {a.cierre.medianaMensajesHastaHorario !== null ? ` · mediana de ${a.cierre.medianaMensajesHastaHorario} mensajes hasta proponer horario` : ""}
            {a.cierre.datosPedidos.length > 0 ? ` · piden: ${a.cierre.datosPedidos.map((d) => `${d.dato} (${d.veces})`).join(", ")}` : ""}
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

      <Propuestas proposals={proposals} total={a.analizadas} onDecidir={onDecidir} onRevertir={onRevertir} />
    </div>
  );
}
