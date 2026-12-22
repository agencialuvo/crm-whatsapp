"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, FileArchive, Loader2, MessagesSquare, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ESTRATOS, type Estrato } from "@/lib/conversation-analysis/config";
import { EXPORTACION_LIMITES } from "@/lib/conversation-analysis/exportacion";
import { OPCIONES_CHATS, OPCIONES_MENSAJES, VENTANA_MAX_DIAS, VENTANA_MIN_DIAS } from "@/lib/conversation-analysis/parametros";
import {
  ENTRADA_DEFECTO,
  ETIQUETA_ESTRATO,
  MB,
  MOTIVOS_RECHAZO,
  consultaDeParametros,
  errorDeArchivos,
  errorDeEntrada,
  estratosSinEfecto,
  excluidosCaben,
  firmaDeExportacion,
  formatearTokens,
  parametrosDeEntrada,
  parsearExcluidos,
  porcentajeDeTope,
  type EntradaPanel,
} from "@/lib/conversation-analysis/ui";
import { leerError, type Estimacion } from "./analisis-tipos";

/**
 * Lanzador del análisis: de dónde salen los chats (la base de Vocero o archivos exportados), cuántos y de cuándo, la
 * estimación (sin llamar al modelo) y la confirmación de privacidad. Los topes son los del servidor; el servidor
 * vuelve a validar todo (aquí solo se evita pedir lo que se sabe inválido).
 */

type Fuente = "base" | "exportacion";
const PRESETS_VENTANA = [30, 60, 90, 120, 180];

function Opcion({ activa, onClick, children, disabled }: { activa: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={activa}
      disabled={disabled}
      onClick={onClick}
      className={`min-h-10 min-w-12 rounded-md border px-3 text-sm transition-colors disabled:opacity-50 ${
        activa ? "border-brand bg-brand-tint font-medium text-brand-text" : "border-border-strong bg-card hover:bg-secondary"
      }`}
    >
      {children}
    </button>
  );
}

export function AnalisisLanzador({ corriendo, onLanzado }: { corriendo: boolean; onLanzado: (id: string) => Promise<void> | void }) {
  const [fuente, setFuente] = useState<Fuente>("base");
  const [entrada, setEntrada] = useState<EntradaPanel>(ENTRADA_DEFECTO);
  const [est, setEst] = useState<Estimacion | null>(null);
  const [estimando, setEstimando] = useState(true);
  const [errEst, setErrEst] = useState<string | null>(null);
  const [archivos, setArchivos] = useState<File[]>([]);
  const [equipo, setEquipo] = useState("");
  const [excluirTxt, setExcluirTxt] = useState("");
  const [firmaEst, setFirmaEst] = useState<string | null>(null);
  const [confirmo, setConfirmo] = useState(false);
  const [lanzando, setLanzando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const inputArchivos = useRef<HTMLInputElement>(null);

  const errEntrada = errorDeEntrada(entrada);
  const params = errEntrada ? null : parametrosDeEntrada(entrada);
  const excluir = useMemo(() => parsearExcluidos(excluirTxt), [excluirTxt]);
  const errArchivos = fuente === "exportacion" && archivos.length > 0 ? errorDeArchivos(archivos) : null;
  const errExcluir = excluidosCaben(excluir) ? null : "La lista de nombres a excluir es demasiado larga";
  const firmaActual = params ? firmaDeExportacion(params, archivos, equipo, excluir) : null;
  const estVigente = fuente === "exportacion" ? firmaEst !== null && firmaEst === firmaActual : true;

  // Fuente «base»: la estimación se recalcula sola al cambiar lo elegido (con una pausa para no pedir en cada tecla).
  const consulta = params ? consultaDeParametros(params) : null;
  useEffect(() => {
    if (fuente !== "base") return;
    if (!consulta) {
      setEstimando(false);
      return;
    }
    const mio = ++seq.current;
    setEstimando(true);
    const t = setTimeout(() => {
      void (async () => {
        const res = await fetch(`/api/analisis-conversaciones/estimacion?${consulta}`).catch(() => null);
        if (mio !== seq.current) return;
        if (!res) setErrEst("No se pudo conectar");
        else if (!res.ok) setErrEst(await leerError(res));
        else {
          setErrEst(null);
          setEst((await res.json()) as Estimacion);
        }
        if (mio === seq.current) setEstimando(false);
      })();
    }, 350);
    return () => clearTimeout(t);
  }, [fuente, consulta]);

  function cambiarFuente(f: Fuente) {
    if (f === fuente) return;
    seq.current++;
    setFuente(f);
    setEst(null);
    setErrEst(null);
    setFirmaEst(null);
    setError(null);
    setConfirmo(false);
    setEstimando(f === "base");
  }

  function formExportacion(modo: "estimar" | "analizar"): FormData {
    const fd = new FormData();
    for (const a of archivos) fd.append("archivos", a);
    if (equipo.trim()) fd.set("equipo", equipo.trim());
    if (excluir.length) fd.set("excluir", JSON.stringify(excluir));
    fd.set("parametros", JSON.stringify(params));
    fd.set("modo", modo);
    if (modo === "analizar") fd.set("confirmar", "true");
    return fd;
  }

  async function calcularExportacion() {
    if (!params || errArchivos || errExcluir) return;
    setErrEst(null);
    setError(null);
    setEstimando(true);
    const firma = firmaActual;
    const res = await fetch("/api/analisis-conversaciones/exportacion", { method: "POST", body: formExportacion("estimar") }).catch(() => null);
    setEstimando(false);
    if (!res) return setErrEst("No se pudo conectar");
    if (!res.ok) {
      setEst(null);
      setFirmaEst(null);
      return setErrEst(await leerError(res));
    }
    setEst((await res.json()) as Estimacion);
    setFirmaEst(firma);
  }

  async function lanzar() {
    if (!params) return;
    setError(null);
    setLanzando(true);
    const res =
      fuente === "base"
        ? await fetch("/api/analisis-conversaciones", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ confirmar: true, parametros: params }),
          }).catch(() => null)
        : await fetch("/api/analisis-conversaciones/exportacion", { method: "POST", body: formExportacion("analizar") }).catch(() => null);
    setLanzando(false);
    if (!res) return setError("No se pudo conectar");
    if (!res.ok) return setError(await leerError(res));
    const { id } = (await res.json()) as { id: string };
    setConfirmo(false);
    if (fuente === "exportacion") {
      // Los archivos ya no hacen falta (el servidor los tiene en memoria solo mientras corre).
      setArchivos([]);
      setEst(null);
      setFirmaEst(null);
      if (inputArchivos.current) inputArchivos.current.value = "";
    }
    await onLanzado(id);
  }

  const puedeLanzar =
    confirmo && !lanzando && !corriendo && !estimando && params !== null && !!est && est.suficiente && estVigente && !errArchivos && !errExcluir;
  const toggleEstrato = (e: Estrato) =>
    setEntrada((p) => ({ ...p, estratos: p.estratos.includes(e) ? p.estratos.filter((x) => x !== e) : [...p.estratos, e] }));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <ShieldCheck className="h-4 w-4 text-primary" /> Antes de empezar: privacidad
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>
              Los textos se <strong>anonimizan</strong> (teléfonos, correos, enlaces y el nombre del cliente) y se envían a{" "}
              <strong>tu proveedor de IA</strong> (Ajustes → IA). Se recortan y no se manda el contenido de las automatizaciones ni
              plantillas.
            </li>
            <li>
              <strong>No se guardan copias de los chats</strong>: solo el informe y las propuestas, que caducan a los 90 días y puedes
              borrar. En esta pantalla nunca verás el texto de una conversación.
            </li>
            <li>Los números que ignoras (Ajustes → Números ignorados) nunca se leen.</li>
            <li>No se envía ningún mensaje a clientes ni se cambia nada del agente sin que tú lo apruebes.</li>
            <li>El análisis es del equipo en conjunto: no hay ranking de personas.</li>
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Qué analizar</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5 text-sm">
          <div role="radiogroup" aria-label="Fuente de los chats" className="flex flex-wrap gap-2">
            <Opcion activa={fuente === "base"} onClick={() => cambiarFuente("base")} disabled={corriendo}>
              Chats de WhatsApp en Vocero
            </Opcion>
            <Opcion activa={fuente === "exportacion"} onClick={() => cambiarFuente("exportacion")} disabled={corriendo}>
              Archivos exportados (.txt / .zip)
            </Opcion>
          </div>

          {fuente === "exportacion" && (
            <div className="space-y-3 rounded-md border bg-secondary/30 p-3">
              <p className="flex items-center gap-2 font-medium">
                <FileArchive className="h-4 w-4 text-primary" /> Chats exportados de WhatsApp
              </p>
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                <li>En WhatsApp: abre el chat → Más → Exportar chat → <strong>Sin multimedia</strong>. Sirven .txt de Android y iOS, y .zip.</li>
                <li>
                  Los archivos se leen <strong>en memoria</strong>, no se guardan en ninguna parte y se descartan al terminar. Si el servidor se
                  reinicia a mitad del análisis, hay que subirlos otra vez.
                </li>
                <li>
                  Límites: hasta {EXPORTACION_LIMITES.maxArchivos} archivos, {EXPORTACION_LIMITES.maxBytesTxt / MB} MB por .txt,{" "}
                  {EXPORTACION_LIMITES.maxBytesZip / MB} MB por .zip y {EXPORTACION_LIMITES.maxBytesTotal / MB} MB en total. Solo chats de dos
                  personas (los grupos se omiten).
                </li>
                <li>
                  Un chat exportado no sabe de citas ni de traspasos: solo entra como «El cliente dejó de contestar» o «Largas sin resultado».
                </li>
              </ul>
              <div>
                <Label htmlFor="an-archivos">Archivos</Label>
                <input
                  id="an-archivos"
                  ref={inputArchivos}
                  type="file"
                  multiple
                  accept=".txt,.zip,text/plain,application/zip"
                  disabled={corriendo}
                  className="block w-full text-sm file:mr-3 file:rounded-md file:border file:bg-card file:px-3 file:py-2"
                  onChange={(e) => {
                    setArchivos(Array.from(e.target.files ?? []));
                    setError(null);
                  }}
                />
                {archivos.length > 0 && !errArchivos && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {archivos.length} archivo{archivos.length === 1 ? "" : "s"} · {(archivos.reduce((s, a) => s + a.size, 0) / MB).toFixed(1)} MB
                  </p>
                )}
                {errArchivos && <p className="mt-1 text-xs text-destructive">{errArchivos}</p>}
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <Label htmlFor="an-equipo">Nombre del negocio en el chat (opcional)</Label>
                  <Input id="an-equipo" value={equipo} maxLength={120} placeholder="Cómo sale tu negocio en el chat" onChange={(e) => setEquipo(e.target.value)} />
                  <p className="mt-1 text-xs text-muted-foreground">
                    Hace falta si el archivo no se llama «Chat de WhatsApp con …»: así se sabe qué dice el equipo y qué el cliente.
                  </p>
                </div>
                <div>
                  <Label htmlFor="an-excluir">Chats a dejar fuera (uno por línea, opcional)</Label>
                  <Textarea id="an-excluir" rows={3} value={excluirTxt} placeholder="Nombre del contacto tal como sale en el chat" onChange={(e) => setExcluirTxt(e.target.value)} />
                  <p className="mt-1 text-xs text-muted-foreground">
                    Si el chat no muestra un número, no se puede comparar con tus números ignorados: exclúyelo aquí.
                  </p>
                  {errExcluir && <p className="mt-1 text-xs text-destructive">{errExcluir}</p>}
                </div>
              </div>
            </div>
          )}

          <div className="grid gap-5 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label id="an-lbl-chats">Conversaciones a analizar</Label>
              <div role="radiogroup" aria-labelledby="an-lbl-chats" className="flex flex-wrap gap-2">
                {OPCIONES_CHATS.map((n) => (
                  <Opcion key={n} activa={entrada.chats === n} disabled={corriendo} onClick={() => setEntrada((p) => ({ ...p, chats: n }))}>
                    {n}
                  </Opcion>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label id="an-lbl-msgs">Mensajes por conversación (los más recientes)</Label>
              <div role="radiogroup" aria-labelledby="an-lbl-msgs" className="flex flex-wrap gap-2">
                {OPCIONES_MENSAJES.map((n) => (
                  <Opcion key={n} activa={entrada.mensajesPorChat === n} disabled={corriendo} onClick={() => setEntrada((p) => ({ ...p, mensajesPorChat: n }))}>
                    {n}
                  </Opcion>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="an-ventana">
              Ventana: últimos {entrada.ventanaDias || "…"} días ({VENTANA_MIN_DIAS} a {VENTANA_MAX_DIAS})
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="an-ventana"
                inputMode="numeric"
                className="h-10 w-24"
                value={entrada.ventanaDias}
                maxLength={3}
                disabled={corriendo}
                aria-invalid={!!errEntrada && errEntrada.startsWith("Ventana")}
                onChange={(e) => setEntrada((p) => ({ ...p, ventanaDias: e.target.value.replace(/\D/g, "") }))}
              />
              {PRESETS_VENTANA.map((d) => (
                <Opcion key={d} activa={entrada.ventanaDias === String(d)} disabled={corriendo} onClick={() => setEntrada((p) => ({ ...p, ventanaDias: String(d) }))}>
                  {d} d
                </Opcion>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label id="an-lbl-estratos">Tipos de conversación</Label>
            <div role="group" aria-labelledby="an-lbl-estratos" className="grid gap-2 sm:grid-cols-2">
              {ESTRATOS.map((e) => (
                <label key={e} className="flex min-h-10 items-center gap-2 rounded-md border bg-card px-3 text-sm">
                  <input type="checkbox" checked={entrada.estratos.includes(e)} disabled={corriendo} onChange={() => toggleEstrato(e)} />
                  {ETIQUETA_ESTRATO[e]}
                </label>
              ))}
            </div>
            {fuente === "exportacion" && estratosSinEfecto(entrada.estratos) && (
              <p className="text-xs text-warning-text">Un chat exportado solo puede ser «El cliente dejó de contestar» o «Largas sin resultado»: con esta elección no entraría ninguno.</p>
            )}
          </div>

          {errEntrada && <p className="text-sm text-destructive">{errEntrada}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Estimación (no llama al modelo ni gasta monedas)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {fuente === "exportacion" && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => void calcularExportacion()} disabled={estimando || !params || archivos.length === 0 || !!errArchivos || !!errExcluir || corriendo}>
                {estimando ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileArchive className="h-4 w-4" />} Calcular estimación
              </Button>
              {est && !estVigente && <span className="text-xs text-warning-text">Cambiaste algo: vuelve a calcular antes de analizar.</span>}
            </div>
          )}
          {errEst && <p className="text-sm text-destructive">{errEst}</p>}
          {fuente === "base" && estimando && !est && <p className="text-muted-foreground">Calculando…</p>}
          {est && <PanelEstimacion est={est} calculando={fuente === "base" && estimando} obsoleta={!estVigente} />}
          {fuente === "exportacion" && !est && !errEst && !estimando && (
            <p className="text-muted-foreground">Elige los archivos y calcula la estimación para ver cuántos chats se leerían.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 pt-6 text-sm">
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={confirmo} onChange={(e) => setConfirmo(e.target.checked)} disabled={corriendo} />
            <span>Entiendo que se enviarán fragmentos anonimizados de {fuente === "base" ? "mis conversaciones" : "los chats exportados"} a mi proveedor de IA.</span>
          </label>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <Button className="w-full sm:w-auto" onClick={() => void lanzar()} disabled={!puedeLanzar}>
            {corriendo || lanzando ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessagesSquare className="h-4 w-4" />}
            {corriendo ? "Análisis en curso…" : "Analizar conversaciones"}
          </Button>
          {!puedeLanzar && !corriendo && est && !est.suficiente && (
            <p className="text-xs text-muted-foreground">Se necesitan al menos {est.minConversaciones} conversaciones para encontrar patrones.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Extremo de la barra (solo lectura, no es un campo que se teclee). */
const BARRA_COMPLETA = 100;

function Barra({ valor, tope, etiqueta }: { valor: number; tope: number; etiqueta: string }) {
  const pct = porcentajeDeTope(valor, tope);
  return (
    <div>
      <div className="flex justify-between text-xs">
        <span>{etiqueta}</span>
        <span className="text-muted-foreground">
          ~{formatearTokens(valor)} de {formatearTokens(tope)} (tope)
        </span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-secondary" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={BARRA_COMPLETA} aria-label={etiqueta}>
        <div className={`h-full ${pct >= 90 ? "bg-warning" : "bg-brand"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function PanelEstimacion({ est, calculando, obsoleta }: { est: Estimacion; calculando: boolean; obsoleta: boolean }) {
  const d = est.detalleFuente;
  const ex = est.exportacion;
  return (
    <div className={`space-y-3 rounded-md border bg-secondary/40 p-3 ${calculando || obsoleta ? "opacity-60" : ""}`} aria-busy={calculando}>
      <p className="font-medium">
        {est.seleccionadas} de {est.maxConversaciones} conversaciones para esta corrida
        {est.suficiente ? "" : ` · se necesitan al menos ${est.minConversaciones}`}
      </p>
      <ul className="grid gap-1 text-xs sm:grid-cols-2">
        {(Object.keys(ETIQUETA_ESTRATO) as Estrato[]).map((k) => (
          <li key={k} className="flex justify-between gap-2 rounded bg-card px-2 py-1">
            <span>{ETIQUETA_ESTRATO[k]}</span>
            <span className="text-muted-foreground">
              {est.porEstrato[k] ?? 0} de {est.disponibles[k] ?? 0} disp.
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs">
        <strong>{est.excluidasIgnoradas}</strong> chat{est.excluidasIgnoradas === 1 ? "" : "s"} excluido{est.excluidasIgnoradas === 1 ? "" : "s"} por
        estar en tus números ignorados (no se leen).
      </p>
      {d && (
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          {d.chatsSubidos !== undefined && <li>Chats leídos de los archivos: {d.chatsSubidos}</li>}
          {!!d.excluidasPorUsuario && <li>Dejados fuera por ti: {d.excluidasPorUsuario}</li>}
          {!!d.fueraDeVentana && <li>Fuera de la ventana de días: {d.fueraDeVentana}</li>}
          {!!d.sinNumeroVerificable && (
            <li className="flex items-start gap-1 text-warning-text">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
              {d.sinNumeroVerificable} chat{d.sinNumeroVerificable === 1 ? "" : "s"} sin número visible: no se pudo comparar con tus números ignorados. Si alguno
              debe quedar fuera, escríbelo en «Chats a dejar fuera».
            </li>
          )}
        </ul>
      )}
      {ex && (
        <div className="space-y-1 text-xs">
          <p className="text-muted-foreground">
            {ex.archivosLeidos} archivo{ex.archivosLeidos === 1 ? "" : "s"} leído{ex.archivosLeidos === 1 ? "" : "s"} · {ex.chatsLeidos} chat
            {ex.chatsLeidos === 1 ? "" : "s"} válido{ex.chatsLeidos === 1 ? "" : "s"}
            {ex.omitidosPorTope > 0 ? ` · ${ex.omitidosPorTope} omitido(s) por el tope de tamaño` : ""}
          </p>
          {ex.rechazos.length > 0 && (
            <ul className="space-y-0.5 text-warning-text">
              {ex.rechazos.slice(0, 20).map((r, i) => (
                <li key={i} className="break-words">
                  «{r.archivo.slice(0, 60)}» — {MOTIVOS_RECHAZO[r.motivo] ?? r.motivo}
                </li>
              ))}
              {ex.rechazos.length > 20 && <li>… y {ex.rechazos.length - 20} más</li>}
            </ul>
          )}
        </div>
      )}
      <div className="space-y-2">
        <Barra valor={est.tokensEstimados.entrada} tope={est.topeTokens.entrada} etiqueta="Tokens de entrada (estimados)" />
        <Barra valor={est.tokensEstimados.salida} tope={est.topeTokens.salida} etiqueta="Tokens de salida (estimados)" />
        <p className="text-xs text-muted-foreground">Con la llave de tu proveedor. Se mide aparte y no gasta monedas. Es un orden de magnitud.</p>
      </div>
    </div>
  );
}
