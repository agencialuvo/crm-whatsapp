"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import {
  ESTADO_CAMPANA_TEXTO,
  ESTADO_DESTINATARIO_TEXTO,
  ESTADOS_DESTINATARIO,
  PROPOSITO_TEXTO,
  duracionEstimadaMin,
  totalEscritos,
  type AccionCampana,
  type CampanaDto,
  type DestinatariosPaginaDto,
  type EstadoCampana,
  type EstadoDestinatario,
} from "@/lib/segments/campana";
import { porcentaje, RESPUESTA_TEXTO, type EmbudoCampanaDto } from "@/lib/segments/botones";

const nf = new Intl.NumberFormat("es-PE");
/** El avance va de 0 a 100 (no es un campo de porcentaje que se teclee). */
const AVANCE_TOTAL = 100;

const TONO_ESTADO: Record<EstadoCampana, string> = {
  borrador: "bg-subtle text-text-2",
  programada: "border-warning-soft bg-warning-tint text-warning-text",
  en_curso: "border-success-soft bg-success-tint text-success-text",
  pausada: "border-warning-soft bg-warning-tint text-warning-text",
  cancelada: "bg-subtle text-text-3",
  completada: "border-success-soft bg-success-tint text-success-text",
};

function fechaHora(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("es-PE", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
}

function Estado({ e }: { e: EstadoCampana }) {
  return <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${TONO_ESTADO[e]}`}>{ESTADO_CAMPANA_TEXTO[e]}</span>;
}

function Contador({ titulo, valor, tono }: { titulo: string; valor: number; tono?: "ok" | "aviso" }) {
  const color = tono === "ok" ? "text-success-text" : tono === "aviso" ? "text-danger-text" : "text-foreground";
  return (
    <div className="rounded-lg border bg-card px-3 py-2">
      <p className="text-xs font-semibold text-text-2">{titulo}</p>
      <p className={`text-xl font-bold ${color}`} data-testid={`campana-${titulo.toLowerCase().replace(/\s+/g, "-")}`}>
        {nf.format(valor)}
      </p>
    </div>
  );
}

/** Resultados de la campaña, plegables para no recargar la pantalla: envío, respuesta por botón y conversión. */
function Resultados({ e }: { e: EmbudoCampanaDto }) {
  const fila = (titulo: string, valor: number, base?: number) => (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-text-2">{titulo}</span>
      <span className="font-semibold">
        {nf.format(valor)}
        {base !== undefined && base > 0 ? <span className="ml-1 text-xs font-normal text-text-3">({porcentaje(valor, base)} %)</span> : null}
      </span>
    </div>
  );
  const respondieron = e.respuestas.si + e.respuestas.no;
  return (
    <details className="rounded-lg border bg-card px-3 py-2" open data-testid="campana-resultados">
      <summary className="cursor-pointer text-sm font-semibold">Resultados</summary>
      <div className="mt-2 grid gap-4 sm:grid-cols-3">
        <div className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wide text-text-3">Envío</p>
          {fila("Se les escribió", e.enviados)}
          {fila("Entregados", e.entregados, e.enviados)}
          {fila("Leídos", e.leidos, e.enviados)}
          {fila("Fallaron", e.fallidos)}
        </div>
        <div className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wide text-text-3">Respuesta</p>
          {fila(`«${RESPUESTA_TEXTO.si}»`, e.respuestas.si, e.enviados)}
          {fila(`«${RESPUESTA_TEXTO.no}»`, e.respuestas.no, e.enviados)}
          {fila("Sin respuesta", e.respuestas.sinRespuesta, e.enviados)}
          {respondieron === 0 && e.enviados > 0 && <p className="text-xs text-text-3">Los botones se miden si la plantilla los trae.</p>}
        </div>
        <div className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wide text-text-3">Después del envío</p>
          {fila("Agendaron una cita", e.conversion.agendaron, e.enviados)}
          {fila("Pagaron en Caja", e.conversion.pagaron, e.enviados)}
          {e.respuestas.si > 0 && fila(`Agendaron tras «${RESPUESTA_TEXTO.si}»`, e.conversion.agendaronTrasSi, e.respuestas.si)}
        </div>
      </div>
      {e.omitidos.length > 0 && (
        <div className="mt-3 border-t pt-2">
          <p className="text-xs font-bold uppercase tracking-wide text-text-3">No se les escribió</p>
          <ul className="mt-1 grid gap-x-6 sm:grid-cols-2">
            {e.omitidos.map((o) => (
              <li key={o.motivo} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="text-text-2">{o.texto}</span>
                <span className="font-semibold">{nf.format(o.cantidad)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

const ACCION_TEXTO: Record<AccionCampana, { boton: string; confirmar: (c: CampanaDto) => string | null }> = {
  lanzar: {
    boton: "Lanzar campaña",
    confirmar: (c) =>
      `Vas a empezar a enviar mensajes de WhatsApp a ${nf.format(c.contadores.pendiente)} personas, ${c.loteTamano} cada ${Math.round(c.intervaloSegundos / 60)} min. ` +
      `Podrás pausarla o cancelarla cuando quieras. ¿Lanzar «${c.nombre}»?`,
  },
  pausar: { boton: "Pausar", confirmar: () => null },
  reanudar: { boton: "Reanudar", confirmar: () => null },
  cancelar: {
    boton: "Cancelar campaña",
    confirmar: (c) => `Nadie más recibirá esta campaña (a quienes ya se les escribió no se les puede deshacer). ¿Cancelar «${c.nombre}»?`,
  },
};

function accionesDe(e: EstadoCampana): AccionCampana[] {
  switch (e) {
    case "borrador":
      return ["lanzar", "cancelar"];
    case "programada":
    case "en_curso":
      return ["pausar", "cancelar"];
    case "pausada":
      return ["reanudar", "cancelar"];
    default:
      return [];
  }
}

function Detalle({ id, onCambio }: { id: string; onCambio: () => void }) {
  const [c, setC] = useState<CampanaDto | null>(null);
  const [lista, setLista] = useState<DestinatariosPaginaDto | null>(null);
  const [embudo, setEmbudo] = useState<EmbudoCampanaDto | null>(null);
  const [estado, setEstado] = useState<EstadoDestinatario | "todos">("todos");
  const [pagina, setPagina] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const seq = useRef(0);

  const cargar = useCallback(async () => {
    const mia = ++seq.current;
    try {
      const [camp, dest, emb] = await Promise.all([
        apiFetch<{ campana: CampanaDto }>(`/api/segmentos/campanas/${id}`),
        apiFetch<DestinatariosPaginaDto>(`/api/segmentos/campanas/${id}/destinatarios?estado=${estado}&pagina=${pagina}&porPagina=25`),
        // El embudo es un extra: si falla, el resto de la pantalla sigue.
        apiFetch<{ embudo: EmbudoCampanaDto }>(`/api/segmentos/campanas/${id}/embudo`).catch(() => null),
      ]);
      if (mia !== seq.current) return;
      setC(camp.campana);
      setEmbudo(emb?.embudo ?? null);
      setLista(dest);
      setError(null);
    } catch (err) {
      if (mia === seq.current) setError(describeError(err));
    }
  }, [id, estado, pagina]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // Una campaña viva se refresca sola: los números se mueven mientras sale cada tanda.
  const viva = c?.estado === "en_curso" || c?.estado === "programada";
  useEffect(() => {
    if (!viva) return;
    const t = setInterval(() => void cargar(), 10_000);
    return () => clearInterval(t);
  }, [viva, cargar]);

  async function hacer(accion: AccionCampana) {
    if (!c) return;
    const aviso = ACCION_TEXTO[accion].confirmar(c);
    if (aviso && !window.confirm(aviso)) return;
    setOcupado(true);
    setError(null);
    try {
      await apiFetch(`/api/segmentos/campanas/${id}/accion`, { method: "POST", json: { accion } });
      await cargar();
      onCambio();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setOcupado(false);
    }
  }

  if (!c) return error ? <p role="alert" className="text-sm text-danger-text">{error}</p> : <p className="text-sm text-text-3">Cargando…</p>;

  const k = c.contadores;
  const escritos = totalEscritos(k);
  const avance = k.total - k.omitido > 0 ? Math.round(((escritos + k.fallido) / (k.total - k.omitido)) * 100) : 0;
  const totalPaginas = lista ? Math.max(1, Math.ceil(lista.total / lista.porPagina)) : 1;

  return (
    <div className="space-y-4" data-testid="campana-detalle">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">{c.nombre}</h2>
          <p className="text-xs text-text-3">
            {PROPOSITO_TEXTO[c.proposito].titulo}
            {c.exigeConsentimiento ? " · solo a quien aceptó recibir mensajes" : ""} · mensaje: {c.flujoNombre ?? "el flujo ya no existe"} · {c.loteTamano} personas cada{" "}
            {Math.round(c.intervaloSegundos / 60)} min · máximo {nf.format(c.maxDestinatarios)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Estado e={c.estado} />
          {accionesDe(c.estado).map((a) => (
            <Button key={a} variant={a === "cancelar" ? "outline" : "default"} disabled={ocupado} onClick={() => void hacer(a)}>
              {ACCION_TEXTO[a].boton}
            </Button>
          ))}
        </div>
      </div>

      {c.estado === "borrador" && (
        <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-sm text-warning-text" role="note">
          Es un borrador: <strong>todavía no se envió nada</strong>. Revisa la lista y, cuando estés lista, pulsa «Lanzar campaña». Con este ritmo tardaría
          unos {duracionEstimadaMin(k.pendiente, c.loteTamano, c.intervaloSegundos)} min.
        </p>
      )}
      {c.estado === "pausada" && (
        <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-sm text-warning-text" role="status">
          {c.motivoPausa === "many_failures"
            ? "Se pausó sola porque muchos envíos fallaron. Revisa los fallos abajo y reanúdala cuando esté resuelto."
            : c.motivoPausa === "flow_inactive"
              ? "Se pausó sola porque el flujo con que se envía está apagado o ya no existe."
              : c.motivoPausa === "meta_131048"
                ? "Se pausó sola: Meta frenó tu número por límite de spam (131048). Revisa la calidad del número, baja el ritmo y espera una hora antes de reanudarla."
                : c.motivoPausa === "meta_131049"
                  ? "Se pausó sola: Meta limitó los mensajes de marketing a varias personas (131049). Prefiere un seguimiento de utilidad o escribe a menos gente; espera una hora antes de reanudarla."
                  : c.motivoPausa === "meta_130429"
                    ? "Se pausó sola: Meta rechazó envíos por exceso de velocidad (130429). Baja la tanda o alarga el intervalo y espera una hora antes de reanudarla."
                    : "Está en pausa: no sale ningún mensaje. Lo que estaba por salir volverá a la fila al reanudarla."}
        </p>
      )}
      {c.estado === "programada" && <p className="text-sm text-text-2">Empieza el {fechaHora(c.programadaPara)}.</p>}
      {c.estado === "en_curso" && <p className="text-xs text-text-3">Próxima tanda: {fechaHora(c.proximoLoteEn)}. Esta pantalla se actualiza sola.</p>}

      {error && (
        <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
          {error}
        </p>
      )}

      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Contador titulo="Por enviar" valor={k.pendiente} />
        <Contador titulo="En cola" valor={k.encolado} />
        <Contador titulo="Enviados" valor={escritos} tono="ok" />
        <Contador titulo="Agendaron o compraron" valor={k.convertido} tono="ok" />
        <Contador titulo="No se les escribió" valor={k.omitido} />
        <Contador titulo="Fallaron" valor={k.fallido} tono={k.fallido > 0 ? "aviso" : undefined} />
      </div>
      {(c.estado === "en_curso" || c.estado === "pausada") && (
        <div className="h-2 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuenow={avance} aria-valuemin={0} aria-valuemax={AVANCE_TOTAL} aria-label="Avance de la campaña">
          <div className="h-full bg-success-text" style={{ width: `${Math.min(100, avance)}%` }} />
        </div>
      )}

      {embudo && embudo.enviados + embudo.fallidos + embudo.encolados > 0 && <Resultados e={embudo} />}

      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Qué destinatarios ver">
        {(["todos", ...ESTADOS_DESTINATARIO] as const).map((e) => (
          <button
            key={e}
            type="button"
            role="tab"
            aria-selected={estado === e}
            onClick={() => { setEstado(e); setPagina(1); }}
            className={`h-8 rounded-full border px-3 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft ${estado === e ? "border-brand bg-brand-soft" : "bg-chip text-text-2 hover:bg-subtle"}`}
          >
            {e === "todos" ? "Todos" : ESTADO_DESTINATARIO_TEXTO[e]}
          </button>
        ))}
      </div>

      {lista && lista.total === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-text-2">No hay destinatarios en esta parte de la lista.</p>
      ) : (
        lista && (
          <>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[640px] text-sm" data-testid="campana-destinatarios">
                <thead>
                  <tr className="border-b bg-subtle text-left text-xs font-semibold text-text-2">
                    <th className="px-3 py-2">Contacto</th>
                    <th className="px-3 py-2">Estado</th>
                    <th className="px-3 py-2">Motivo</th>
                    <th className="px-3 py-2">Enviado</th>
                  </tr>
                </thead>
                <tbody>
                  {lista.items.map((d) => (
                    <tr key={d.contactId} className="border-b last:border-0 align-top">
                      <td className="px-3 py-2">
                        <p className="font-semibold">{d.nombre}</p>
                        <p className="text-xs text-text-3">{d.telefono ?? "Sin teléfono"}</p>
                      </td>
                      <td className="px-3 py-2">{ESTADO_DESTINATARIO_TEXTO[d.estado]}</td>
                      <td className="px-3 py-2 text-text-2">{d.motivo ?? "—"}</td>
                      <td className="px-3 py-2 text-text-2">{fechaHora(d.enviadoEn)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-text-3">
              <span>
                {nf.format(lista.total)} destinatario{lista.total === 1 ? "" : "s"} · página {pagina} de {totalPaginas}
              </span>
              <div className="flex gap-2">
                <Button variant="outline" disabled={pagina <= 1} onClick={() => setPagina((p) => Math.max(1, p - 1))}>Anterior</Button>
                <Button variant="outline" disabled={pagina >= totalPaginas} onClick={() => setPagina((p) => p + 1)}>Siguiente</Button>
              </div>
            </div>
          </>
        )
      )}
    </div>
  );
}

/** Segmentos — las campañas: lista, estado, contadores y acciones. Lanzar es lo único que envía, y se pide a propósito. */
export function CampaignsClient({ abrirId }: { abrirId?: string | null }) {
  const [campanas, setCampanas] = useState<CampanaDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [abierta, setAbierta] = useState<string | null>(abrirId ?? null);

  const cargar = useCallback(async () => {
    try {
      setCampanas((await apiFetch<{ campanas: CampanaDto[] }>("/api/segmentos/campanas")).campanas);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-text-2">
          Las campañas escriben a un segmento por tandas. Se crean desde la{" "}
          <Link href="/automatizaciones/segmentos" className="underline">vista previa de segmentos</Link> y no envían nada hasta que las lances.
        </p>
        <Link href="/automatizaciones/segmentos" className="text-sm font-semibold underline">Crear una campaña</Link>
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
          <span>{error}</span>
          <Button variant="outline" onClick={() => void cargar()}>Reintentar</Button>
        </div>
      )}
      {!campanas && !error && <p className="text-sm text-text-3">Cargando…</p>}
      {campanas && campanas.length === 0 && (
        <div className="rounded-lg border border-dashed px-4 py-10 text-center">
          <p className="text-sm font-semibold">Todavía no hay campañas.</p>
          <p className="mt-1 text-xs text-text-3">Filtra tus contactos en Segmentos y pulsa «Crear campaña con estos filtros».</p>
        </div>
      )}

      {campanas && campanas.length > 0 && (
        <ul className="grid gap-2" data-testid="campanas-lista">
          {campanas.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => setAbierta(abierta === c.id ? null : c.id)}
                aria-expanded={abierta === c.id}
                className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 text-left hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft ${abierta === c.id ? "border-brand" : ""}`}
              >
                <span>
                  <span className="block text-sm font-semibold">{c.nombre}</span>
                  <span className="block text-xs text-text-3">
                    {PROPOSITO_TEXTO[c.proposito].titulo} · creada {fechaHora(c.creadaEn)}
                  </span>
                </span>
                <span className="flex items-center gap-3 text-xs text-text-2">
                  <span>{nf.format(totalEscritos(c.contadores))} enviados</span>
                  <span>{nf.format(c.contadores.pendiente + c.contadores.encolado)} por salir</span>
                  <Estado e={c.estado} />
                </span>
              </button>
              {abierta === c.id && (
                <div className="mt-2 rounded-lg border bg-card p-4">
                  <Detalle id={c.id} onCambio={() => void cargar()} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
