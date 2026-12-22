"use client";

import { useMemo, useState } from "react";
import { Check, ChevronDown, RotateCcw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { compararTextos, esTipoBloque, valorNuevoDe } from "@/lib/conversation-analysis/bloques";
import { LIMITES_PROPUESTA, PROPUESTAS_APLICABLES } from "@/lib/conversation-analysis/esquemas";
import {
  ETIQUETA_ESTADO,
  grupoDe,
  grupoInicial,
  hayCambios,
  resumirDiff,
  type GrupoPropuesta,
} from "@/lib/conversation-analysis/ui";
import { TIPOS, fmtFecha, type Comparacion, type Propuesta, type TipoPropuesta } from "./analisis-tipos";

/**
 * Propuestas del análisis como BORRADORES revisables: se ve el texto actual contra el propuesto (con cambios
 * resaltados), se puede editar antes de aplicar y, ya aplicada, revertir. Nada se aplica sin un clic de una persona.
 */

export type Decidir = (p: Propuesta, cuerpo: Record<string, unknown>) => Promise<string | null>;
export type Revertir = (p: Propuesta) => Promise<string | null>;

const TOPE_TEXTO: Partial<Record<TipoPropuesta, number>> = {
  tono: LIMITES_PROPUESTA.tono,
  saludo: LIMITES_PROPUESTA.saludo,
  instrucciones: LIMITES_PROPUESTA.instrucciones,
  calificacion: LIMITES_PROPUESTA.bloque,
  objeciones: LIMITES_PROPUESTA.bloque,
  contexto: LIMITES_PROPUESTA.bloque,
  regla_escalado: LIMITES_PROPUESTA.regla,
  regla_agenda: LIMITES_PROPUESTA.regla,
};

const NOTA_APLICAR: Partial<Record<TipoPropuesta, string>> = {
  tono: "Reemplaza el tono del agente.",
  saludo: "Reemplaza el saludo del agente.",
  instrucciones: "Reemplaza las instrucciones principales del agente.",
  calificacion: "Agrega (o actualiza) este bloque dentro de las instrucciones; el resto no se toca.",
  objeciones: "Agrega (o actualiza) este bloque dentro de las instrucciones; el resto no se toca.",
  contexto: "Agrega (o actualiza) este bloque dentro de las instrucciones; el resto no se toca.",
};

export function Propuestas({
  proposals,
  total,
  onDecidir,
  onRevertir,
}: {
  proposals: Propuesta[];
  total: number;
  onDecidir: Decidir;
  onRevertir: Revertir;
}) {
  const conteo = useMemo(() => {
    const c: Record<GrupoPropuesta, number> = { borradores: 0, aplicadas: 0, cerradas: 0 };
    for (const p of proposals) c[grupoDe(p.status)]++;
    return c;
  }, [proposals]);
  const [filtro, setFiltro] = useState<GrupoPropuesta | "todas">(() => grupoInicial(proposals.map((p) => p.status)));
  const visibles = proposals.filter((p) => filtro === "todas" || grupoDe(p.status) === filtro);
  const chip = (id: GrupoPropuesta | "todas", texto: string) => (
    <button
      key={id}
      type="button"
      aria-pressed={filtro === id}
      onClick={() => setFiltro(id)}
      className={`min-h-9 rounded-md border px-3 text-xs ${filtro === id ? "border-brand bg-brand-tint font-medium text-brand-text" : "border-border-strong bg-card"}`}
    >
      {texto}
    </button>
  );

  return (
    <div className="space-y-3">
      <p className="kicker">Propuestas (borradores para que decidas)</p>
      {proposals.length === 0 ? (
        <p className="text-sm text-muted-foreground">No hay propuestas en este análisis.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar propuestas">
            {chip("borradores", `Borradores (${conteo.borradores})`)}
            {chip("aplicadas", `Aplicadas (${conteo.aplicadas})`)}
            {chip("cerradas", `Cerradas (${conteo.cerradas})`)}
            {chip("todas", `Todas (${proposals.length})`)}
          </div>
          {visibles.length === 0 && <p className="text-sm text-muted-foreground">No hay propuestas en este grupo.</p>}
          {visibles.map((p) => (
            <PropuestaCard key={p.id} p={p} total={total} onDecidir={onDecidir} onRevertir={onRevertir} />
          ))}
        </>
      )}
    </div>
  );
}

function claseLinea(tipo: "igual" | "quitada" | "agregada"): string {
  return tipo === "agregada" ? "bg-success-tint text-success-text" : tipo === "quitada" ? "bg-danger-tint text-danger-text line-through decoration-1" : "text-muted-foreground";
}

/** Los cambios línea a línea (los iguales lejos de un cambio se resumen) y, aparte, los dos textos completos. */
export function VistaDiff({ actual, propuesto, etiquetaActual = "Actual", etiquetaPropuesto = "Propuesto", diff }: { actual: string | null; propuesto: string; etiquetaActual?: string; etiquetaPropuesto?: string; diff: Comparacion["diff"] }) {
  const tramos = useMemo(() => resumirDiff(diff, 2), [diff]);
  if (!hayCambios(diff)) return <p className="text-xs text-muted-foreground">Sin cambios respecto al valor actual.</p>;
  return (
    <div className="space-y-2">
      <div className="max-h-72 overflow-auto rounded-md border bg-card text-xs" role="group" aria-label="Cambios">
        {tramos.map((t, i) =>
          t.tipo === "omitidas" ? (
            <p key={i} className="bg-secondary/50 px-2 py-0.5 text-center text-[11px] text-muted-foreground">
              … {t.cantidad} línea{t.cantidad === 1 ? "" : "s"} sin cambios …
            </p>
          ) : (
            <p key={i} className={`whitespace-pre-wrap break-words px-2 py-0.5 ${claseLinea(t.tipo)}`}>
              <span aria-hidden className="mr-1 select-none font-mono">{t.tipo === "agregada" ? "+" : t.tipo === "quitada" ? "−" : " "}</span>
              <span className="sr-only">{t.tipo === "agregada" ? "Agregada: " : t.tipo === "quitada" ? "Quitada: " : ""}</span>
              {t.texto || " "}
            </p>
          )
        )}
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer select-none text-brand-text">
          Ver los dos textos completos <ChevronDown className="inline h-3 w-3" />
        </summary>
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          <div>
            <p className="mb-1 font-medium">{etiquetaActual}</p>
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-card p-2 font-sans">{actual?.trim() ? actual : "(vacío)"}</pre>
          </div>
          <div>
            <p className="mb-1 font-medium">{etiquetaPropuesto}</p>
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-card p-2 font-sans">{propuesto || "(vacío)"}</pre>
          </div>
        </div>
      </details>
    </div>
  );
}

function PropuestaCard({ p, total, onDecidir, onRevertir }: { p: Propuesta; total: number; onDecidir: Decidir; onRevertir: Revertir }) {
  const [pregunta, setPregunta] = useState(p.payload.pregunta ?? "");
  const [respuesta, setRespuesta] = useState(p.payload.respuesta ?? "");
  const [texto, setTexto] = useState(p.payload.texto ?? "");
  const [ocupado, setOcupado] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const aplicable = PROPUESTAS_APLICABLES.includes(p.kind);
  const abierta = p.status === "proposed";
  const tope = TOPE_TEXTO[p.kind] ?? LIMITES_PROPUESTA.regla;
  const c = p.comparacion;
  const sobreElPerfil = c !== null;
  const esKb = p.kind === "kb_qa";

  // Mientras es borrador la comparación sigue lo que la persona escribe; ya decidida, es lo que el servidor guardó.
  const vivo = useMemo(() => {
    if (!c || !abierta) return null;
    const propuesto = valorNuevoDe(p.kind, c.actual, texto.trim());
    return { propuesto, diff: compararTextos(c.actual, propuesto) };
  }, [c, abierta, p.kind, texto]);

  async function ir(accion: () => Promise<string | null>) {
    setErr(null);
    setOcupado(true);
    setErr(await accion());
    setOcupado(false);
  }
  const aplicar = () => {
    if (esTipoBloque(p.kind) || p.kind === "instrucciones") {
      if (!window.confirm("Se cambiarán las instrucciones del agente. Guardamos la versión actual para que puedas revertir. ¿Aplicar?")) return;
    }
    void ir(() => onDecidir(p, { accion: "aplicar", ...(esKb ? { pregunta, respuesta } : { texto }) }));
  };
  const revertir = () => {
    if (!window.confirm("Se devolverá el valor anterior a esta propuesta. ¿Revertir?")) return;
    void ir(() => onRevertir(p));
  };

  const faltaDato = esKb ? !pregunta.trim() || !respuesta.trim() || /\[COMPLETAR/.test(respuesta) : !texto.trim() || /\[COMPLETAR/.test(texto);
  const largo = !esKb && texto.length > tope;

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{TIPOS[p.kind]}</Badge>
          <CardTitle className="text-sm">{p.title}</CardTitle>
          <Badge variant={p.status === "applied" ? "success" : p.status === "reverted" ? "warning" : "outline"}>{ETIQUETA_ESTADO[p.status]}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Se apoya en {p.evidenceCount} de {total} conversaciones{p.reason ? ` · ${p.reason}` : ""}
        </p>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {esKb ? (
          <div className="space-y-2">
            <div>
              <Label htmlFor={`q-${p.id}`}>Pregunta</Label>
              <Input id={`q-${p.id}`} value={pregunta} maxLength={LIMITES_PROPUESTA.pregunta} disabled={!abierta} onChange={(e) => setPregunta(e.target.value)} />
            </div>
            <div>
              <Label htmlFor={`a-${p.id}`}>Respuesta</Label>
              <Textarea id={`a-${p.id}`} rows={3} value={respuesta} maxLength={LIMITES_PROPUESTA.respuesta} disabled={!abierta} onChange={(e) => setRespuesta(e.target.value)} />
              {abierta && /\[COMPLETAR/.test(respuesta) && (
                <p className="mt-1 text-xs text-warning-text">Completa los datos marcados con [COMPLETAR: …] antes de aplicar.</p>
              )}
            </div>
            {abierta && <p className="text-xs text-muted-foreground">Al aplicar se agrega a la base de conocimiento; al revertir se borra esa entrada (si no la editaste).</p>}
          </div>
        ) : (
          <div className="space-y-2">
            {abierta && sobreElPerfil && NOTA_APLICAR[p.kind] && <p className="text-xs text-muted-foreground">{NOTA_APLICAR[p.kind]}</p>}
            {p.kind === "instrucciones" && c?.baseCambio && abierta && (
              <p className="rounded-md border border-warning-soft bg-warning-tint p-2 text-xs text-warning-text">
                Las instrucciones del agente cambiaron desde que se redactó este borrador. Revisa los cambios: al aplicar se compara con lo que hay hoy.
              </p>
            )}
            <Label htmlFor={`t-${p.id}`}>{(p.kind === "instrucciones" ? "Instrucciones propuestas" : "Texto propuesto") + (abierta ? " (puedes editarlo)" : "")}</Label>
            <Textarea
              id={`t-${p.id}`}
              rows={p.kind === "instrucciones" ? 10 : 4}
              value={texto}
              maxLength={tope}
              disabled={!abierta}
              onChange={(e) => setTexto(e.target.value)}
            />
            {abierta && <p className="text-right text-[11px] text-muted-foreground">{texto.length} / {tope}</p>}
            {abierta && /\[COMPLETAR/.test(texto) && <p className="text-xs text-warning-text">Completa los datos marcados con [COMPLETAR: …] antes de aplicar.</p>}
            {!aplicable && (
              <p className="text-xs text-muted-foreground">Es una sugerencia: cópiala a Agente → Reglas si te sirve y márcala como revisada. No se aplica sola.</p>
            )}
            {sobreElPerfil && abierta && vivo && <VistaDiff actual={c.actual} propuesto={vivo.propuesto} diff={vivo.diff} />}
            {sobreElPerfil && !abierta && p.status === "applied" && c && (
              <>
                <p className="text-xs font-medium">Lo que se cambió al aplicar</p>
                <VistaDiff actual={c.diff.filter((d) => d.tipo !== "agregada").map((d) => d.texto).join("\n")} propuesto={c.propuesto} etiquetaActual="Antes" etiquetaPropuesto="Después" diff={c.diff} />
              </>
            )}
          </div>
        )}

        {p.status === "applied" && (
          <div className="space-y-1">
            {c?.revertible === false && (
              <p className="text-xs text-warning-text">
                El valor cambió después de aplicarla (a mano o con otra propuesta), así que ya no se revierte automáticamente. Revísalo en Ajustes → Agente.
              </p>
            )}
            <Button variant="outline" className="w-full sm:w-auto" disabled={ocupado || c?.revertible === false} onClick={revertir}>
              <RotateCcw className="h-4 w-4" /> Revertir
            </Button>
          </div>
        )}
        {p.status === "reverted" && (
          <p className="text-xs text-muted-foreground">Se revirtió{p.revertedAt ? ` el ${fmtFecha(p.revertedAt)}` : ""}: el agente volvió al valor anterior.</p>
        )}
        {err && (
          <p role="alert" className="text-xs text-destructive">
            {err}
          </p>
        )}
        {abierta && (
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {aplicable ? (
              <Button disabled={ocupado || faltaDato || largo || (!esKb && sobreElPerfil && vivo !== null && !hayCambios(vivo.diff))} onClick={aplicar}>
                <Check className="h-4 w-4" /> Aplicar
              </Button>
            ) : (
              <Button disabled={ocupado} onClick={() => void ir(() => onDecidir(p, { accion: "revisada" }))}>
                <Check className="h-4 w-4" /> Marcar como revisada
              </Button>
            )}
            <Button variant="outline" disabled={ocupado} onClick={() => void ir(() => onDecidir(p, { accion: "descartar" }))}>
              <X className="h-4 w-4" /> Descartar
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
