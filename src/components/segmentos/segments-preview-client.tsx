"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CampaignCreateForm } from "@/components/segmentos/campaign-create-form";
import { Button } from "@/components/ui/button";
import { FilterBar, FilterSelect } from "@/components/ui/filter-select";
import { apiFetch, describeError } from "@/components/negocio/api";
import {
  AGENDA_OPCIONES,
  CLIENTE_OPCIONES,
  FILTROS_VACIOS,
  MODO_OPCIONES,
  MOTIVOS,
  MOTIVO_TEXTO,
  ORIGEN_OPCIONES,
  VIA_TEXTO,
  filtrosActivos,
  type ContactoVistaDto,
  type Filtros,
  type MotivoExclusion,
  type OpcionesSegmentosDto,
  type Ver,
  type VistaPreviaDto,
} from "@/lib/segments/filtros";

const POR_PAGINA = 25;

const CONSULTA_OPCIONES = [
  { value: "0", label: "Cualquier momento" },
  { value: "1", label: "Hace 24 h o más" },
  { value: "2", label: "Hace 48 h o más" },
  { value: "3", label: "Hace 72 h (3 días) o más" },
  { value: "7", label: "Hace 1 semana o más" },
  { value: "15", label: "Hace 15 días o más" },
  { value: "30", label: "Hace 1 mes o más" },
  { value: "60", label: "Hace 2 meses o más" },
  { value: "90", label: "Hace 3 meses o más" },
];

const ESTADO_CITA: Record<string, string> = {
  agendada: "Agendada",
  realizada: "Asistió",
  no_show: "No llegó",
  pendiente_pago: "Pendiente de pago",
};

const nf = new Intl.NumberFormat("es-PE");

function fecha(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("es-PE", { day: "numeric", month: "short", year: "numeric" });
}

function Tarjeta({ titulo, valor, ayuda, tono }: { titulo: string; valor: number; ayuda?: string; tono?: "ok" | "aviso" }) {
  const color = tono === "ok" ? "text-success-text" : tono === "aviso" ? "text-danger-text" : "text-foreground";
  return (
    <div className="rounded-lg border bg-card px-4 py-3">
      <p className="text-xs font-semibold text-text-2">{titulo}</p>
      <p className={`mt-1 text-2xl font-bold tracking-tight ${color}`} data-testid={`segmentos-${titulo.toLowerCase()}`}>
        {nf.format(valor)}
      </p>
      {ayuda && <p className="mt-0.5 text-xs text-text-3">{ayuda}</p>}
    </div>
  );
}

function EstadoCelda({ c }: { c: ContactoVistaDto }) {
  if (c.estado === "listo") {
    return (
      <span title={c.via ? VIA_TEXTO[c.via] : undefined} className="inline-flex rounded-full border border-success-soft bg-success-tint px-2 py-0.5 text-xs font-semibold text-success-text">
        Listo
      </span>
    );
  }
  const motivo = c.motivo ? MOTIVO_TEXTO[c.motivo] : null;
  return (
    <span title={motivo?.detalle} className="inline-flex rounded-full border bg-subtle px-2 py-0.5 text-xs font-semibold text-text-2">
      {motivo?.titulo ?? "Excluido"}
    </span>
  );
}

/**
 * Segmentos — vista previa de SOLO LECTURA. Dice cuántos contactos cumplen los filtros, a cuántos se les podría
 * escribir y por qué quedan fuera los demás. No envía nada ni guarda nada: es para confiar en la lista antes de usarla.
 */
export function SegmentsPreviewClient() {
  const [filtros, setFiltros] = useState<Filtros>(FILTROS_VACIOS);
  const [ver, setVer] = useState<Ver>("todos");
  const [pagina, setPagina] = useState(1);
  const [datos, setDatos] = useState<VistaPreviaDto | null>(null);
  const [opciones, setOpciones] = useState<OpcionesSegmentosDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const secuencia = useRef(0);
  const router = useRouter();
  const [creando, setCreando] = useState(false);
  const [soloConPermiso, setSoloConPermiso] = useState(false);

  useEffect(() => {
    apiFetch<OpcionesSegmentosDto>("/api/segmentos/opciones")
      .then(setOpciones)
      .catch(() => setOpciones({ servicios: [], anuncios: [], campanas: [] }));
  }, []);

  const cargar = useCallback(async () => {
    const mia = ++secuencia.current;
    setCargando(true);
    setError(null);
    try {
      const r = await apiFetch<VistaPreviaDto>("/api/segmentos/vista-previa", {
        method: "POST",
        json: { filtros, ver, pagina, porPagina: POR_PAGINA, exigirConsentimiento: soloConPermiso },
      });
      // Una respuesta vieja nunca pisa a una nueva.
      if (mia === secuencia.current) setDatos(r);
    } catch (err) {
      if (mia === secuencia.current) setError(describeError(err));
    } finally {
      if (mia === secuencia.current) setCargando(false);
    }
  }, [filtros, ver, pagina, soloConPermiso]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  function cambiar(parcial: Partial<Filtros>) {
    setFiltros((f) => ({ ...f, ...parcial }));
    setPagina(1);
  }

  const opcionesServicio = useMemo(
    () => (opciones?.servicios ?? []).map((s) => ({ value: s.id, label: s.tipo === "oferta" ? `${s.nombre} (oferta)` : s.nombre })),
    [opciones]
  );
  const opcionesAnuncio = useMemo(
    () =>
      (opciones?.anuncios ?? [])
        .filter((a) => !filtros.campanaId || a.campanaId === filtros.campanaId)
        .map((a) => ({ value: a.id, label: `${a.nombre} · ${nf.format(a.contactos)}` })),
    [opciones, filtros.campanaId]
  );
  const opcionesCampana = useMemo(
    () => (opciones?.campanas ?? []).map((c) => ({ value: c.id, label: `${c.nombre} · ${nf.format(c.contactos)}` })),
    [opciones]
  );

  const activos = filtrosActivos(filtros);
  const sinAnuncio = filtros.origen === "sin_anuncio";
  const totalPaginas = datos ? Math.max(1, Math.ceil(datos.lista.total / datos.lista.porPagina)) : 1;

  return (
    <div className="space-y-5">
      <div role="note" className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-sm text-warning-text">
        <strong>Vista previa de diagnóstico.</strong> Aquí solo ves a quién se podría escribir. Esta pantalla no envía ningún mensaje
        ni guarda nada. Para escribirles, crea una campaña: queda en borrador y no sale nada hasta que la lances.
      </div>

      <FilterBar activeCount={activos} onClear={() => { setFiltros({ ...FILTROS_VACIOS, modo: filtros.modo }); setPagina(1); }} testId="segmentos-filtros">
        <FilterSelect
          ariaLabel="Cliente"
          labelPrefix="Cliente"
          placeholder="Cliente o no"
          searchable={false}
          options={CLIENTE_OPCIONES.filter((o) => o.value !== "cualquiera")}
          value={filtros.cliente === "cualquiera" ? "" : filtros.cliente}
          onChange={(v) => cambiar({ cliente: (v || "cualquiera") as Filtros["cliente"] })}
        />
        <FilterSelect
          ariaLabel="Cita"
          labelPrefix="Cita"
          placeholder="Cualquier estado"
          searchable={false}
          options={AGENDA_OPCIONES.filter((o) => o.value !== "cualquiera")}
          value={filtros.agenda === "cualquiera" ? "" : filtros.agenda}
          onChange={(v) => cambiar({ agenda: (v || "cualquiera") as Filtros["agenda"] })}
          className="w-56"
        />
        <FilterSelect
          ariaLabel="Última consulta"
          labelPrefix="Escribió"
          placeholder="Cualquier momento"
          searchable={false}
          options={CONSULTA_OPCIONES.filter((o) => o.value !== "0")}
          value={filtros.consultaHaceDias > 0 ? String(filtros.consultaHaceDias) : ""}
          onChange={(v) => cambiar({ consultaHaceDias: Number(v) || 0 })}
          className="w-60"
        />
        <FilterSelect
          ariaLabel="Origen"
          labelPrefix="Origen"
          placeholder="Cualquier origen"
          searchable={false}
          options={ORIGEN_OPCIONES.filter((o) => o.value !== "cualquiera")}
          value={filtros.origen === "cualquiera" ? "" : filtros.origen}
          onChange={(v) => cambiar({ origen: (v || "cualquiera") as Filtros["origen"], ...(v === "sin_anuncio" ? { anuncioId: undefined, campanaId: undefined } : {}) })}
          className="w-60"
        />
        {!sinAnuncio && opcionesCampana.length > 0 && (
          <FilterSelect
            ariaLabel="Campaña"
            labelPrefix="Campaña"
            placeholder="Todas"
            options={opcionesCampana}
            value={filtros.campanaId ?? ""}
            onChange={(v) => cambiar({ campanaId: v || undefined, anuncioId: undefined })}
            className="w-64"
          />
        )}
        {!sinAnuncio && opcionesAnuncio.length > 0 && (
          <FilterSelect
            ariaLabel="Anuncio"
            labelPrefix="Anuncio"
            placeholder="Todos"
            options={opcionesAnuncio}
            value={filtros.anuncioId ?? ""}
            onChange={(v) => cambiar({ anuncioId: v || undefined })}
            className="w-64"
          />
        )}
        <FilterSelect
          ariaLabel="Servicio que ya recibió"
          labelPrefix="Ya recibió"
          placeholder="Cualquier servicio"
          options={opcionesServicio}
          value={filtros.servicioRealizadoId ?? ""}
          onChange={(v) => cambiar({ servicioRealizadoId: v || undefined })}
          className="w-64"
        />
        <FilterSelect
          ariaLabel="Servicio de interés"
          labelPrefix="Le interesó"
          placeholder="Cualquier servicio"
          options={opcionesServicio}
          value={filtros.servicioInteresId ?? ""}
          onChange={(v) => cambiar({ servicioInteresId: v || undefined })}
          className="w-64"
        />
      </FilterBar>

      <div className="flex flex-wrap items-center gap-2 text-sm text-text-2">
        <span className="font-semibold">Forma de envío:</span>
        <FilterSelect
          ariaLabel="Forma de envío"
          placeholder="Con plantilla aprobada"
          searchable={false}
          clearable={false}
          defaultValue="plantilla"
          options={MODO_OPCIONES}
          value={filtros.modo}
          onChange={(v) => cambiar({ modo: v === "libre" ? "libre" : "plantilla" })}
          className="w-96 max-w-full"
          minListWidth={380}
        />
      </div>

      <label className="flex items-start gap-2 text-sm text-text-2">
        <input type="checkbox" className="mt-0.5" checked={soloConPermiso} onChange={(e) => { setSoloConPermiso(e.target.checked); setPagina(1); }} />
        <span>
          Ver solo a quien aceptó recibir mensajes de WhatsApp
          <span className="block text-xs text-text-3">Es lo que exige una promoción. Quien no lo aceptó aparece como «Sin permiso para promociones».</span>
        </span>
      </label>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
          <span>{error}</span>
          <Button variant="outline" onClick={() => void cargar()}>
            Reintentar
          </Button>
        </div>
      )}

      {datos?.truncado && (
        <p role="status" className="rounded-md border bg-subtle px-3 py-2 text-sm text-text-2">
          Tu base es muy grande: se analizaron los primeros {nf.format(datos.limiteAnalisis)} contactos que cumplen los filtros. Agrega
          un filtro para ver el conteo completo.
        </p>
      )}

      {!datos && cargando && !error && <p className="text-sm text-text-3">Calculando…</p>}

      {datos && (
        <div className={cargando ? "space-y-5 opacity-60 transition-opacity" : "space-y-5"} aria-busy={cargando}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Tarjeta titulo="Coinciden" valor={datos.totales.coinciden} ayuda="Cumplen los filtros" />
            <Tarjeta
              titulo="Listos"
              valor={datos.totales.listos}
              tono="ok"
              ayuda={
                datos.totales.listos > 0
                  ? [
                      datos.listos.enVentana > 0 ? `${nf.format(datos.listos.enVentana)} escribieron hace menos de 24 h` : null,
                      datos.listos.soloPlantilla > 0 ? `${nf.format(datos.listos.soloPlantilla)} solo con plantilla` : null,
                      datos.listos.abreChat > 0 ? `${nf.format(datos.listos.abreChat)} sin chat (se abre con plantilla)` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : "A nadie se le podría escribir hoy"
              }
            />
            <Tarjeta titulo="Excluidos" valor={datos.totales.excluidos} tono={datos.totales.excluidos > 0 ? "aviso" : undefined} ayuda="Cumplen los filtros pero no se les escribiría" />
          </div>

          {datos.totales.excluidos > 0 && (
            <div className="rounded-lg border bg-card p-4">
              <h3 className="text-sm font-bold">Por qué quedan fuera</h3>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {MOTIVOS.filter((m) => datos.excluidos[m] > 0).map((m: MotivoExclusion) => (
                  <li key={m}>
                    <button
                      type="button"
                      onClick={() => { setVer(ver === m ? "todos" : m); setPagina(1); }}
                      className={`w-full rounded-md border px-3 py-2 text-left hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft ${ver === m ? "border-brand bg-brand-soft" : ""}`}
                    >
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="text-sm font-semibold">{MOTIVO_TEXTO[m].titulo}</span>
                        <span className="text-sm font-bold">{nf.format(datos.excluidos[m])}</span>
                      </span>
                      <span className="mt-0.5 block text-xs text-text-3">{MOTIVO_TEXTO[m].detalle}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3">
            <p className="text-sm text-text-2">
              {datos.totales.listos > 0
                ? `¿Quieres escribirles a los ${nf.format(datos.totales.listos)} listos? Crea una campaña con estos filtros.`
                : "Con estos filtros no hay a quién escribirle hoy."}
            </p>
            <div className="flex gap-2">
              <Link href="/automatizaciones/segmentos/campanas" className="inline-flex h-9 items-center rounded-full border border-border-strong px-4 text-sm font-semibold hover:border-foreground">
                Ver campañas
              </Link>
              <Button disabled={datos.totales.listos === 0 || creando} onClick={() => setCreando(true)}>
                Crear campaña
              </Button>
            </div>
          </div>

          {creando && (
            <CampaignCreateForm
              filtros={filtros}
              listos={datos.totales.listos}
              onCancel={() => setCreando(false)}
              onCreated={(c) => router.push(`/automatizaciones/segmentos/campanas?abrir=${c.id}`)}
            />
          )}

          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Qué contactos ver">
            {([
              ["todos", "Todos"],
              ["listos", "Solo listos"],
              ["excluidos", "Solo excluidos"],
            ] as const).map(([valor, texto]) => (
              <button
                key={valor}
                type="button"
                role="tab"
                aria-selected={ver === valor}
                onClick={() => { setVer(valor); setPagina(1); }}
                className={`h-8 rounded-full border px-3 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-soft ${ver === valor ? "border-brand bg-brand-soft" : "bg-chip text-text-2 hover:bg-subtle"}`}
              >
                {texto}
              </button>
            ))}
            {ver !== "todos" && ver !== "listos" && ver !== "excluidos" && (
              <span className="text-xs text-text-3">Mostrando: {MOTIVO_TEXTO[ver].titulo}</span>
            )}
          </div>

          {datos.lista.total === 0 ? (
            <div className="rounded-lg border border-dashed px-4 py-10 text-center">
              <p className="text-sm font-semibold">
                {datos.totales.coinciden === 0 ? "Ningún contacto cumple estos filtros." : "No hay contactos en esta parte de la lista."}
              </p>
              <p className="mt-1 text-xs text-text-3">
                {datos.totales.coinciden === 0
                  ? "Prueba quitando algún filtro. Los segmentos solo miran contactos de WhatsApp que no están archivados."
                  : "Cambia entre «Todos», «Listos» y «Excluidos» para ver el resto."}
              </p>
              {activos > 0 && (
                <Button variant="outline" className="mt-3" onClick={() => { setFiltros({ ...FILTROS_VACIOS, modo: filtros.modo }); setPagina(1); }}>
                  Limpiar filtros
                </Button>
              )}
            </div>
          ) : (
            <>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full min-w-[900px] text-sm" data-testid="segmentos-tabla">
                  <thead>
                    <tr className="border-b bg-subtle text-left text-xs font-semibold text-text-2">
                      <th className="px-3 py-2">Contacto</th>
                      <th className="px-3 py-2">Estado</th>
                      <th className="px-3 py-2">Origen</th>
                      <th className="px-3 py-2">Última consulta</th>
                      <th className="px-3 py-2">Última cita</th>
                      <th className="px-3 py-2">Compró</th>
                      <th className="px-3 py-2">Le interesó</th>
                    </tr>
                  </thead>
                  <tbody>
                    {datos.lista.items.map((c) => (
                      <tr key={c.id} className="border-b last:border-0 align-top">
                        <td className="px-3 py-2">
                          <p className="font-semibold">{c.nombre}</p>
                          <p className="text-xs text-text-3">{c.telefono ?? "Sin teléfono"}</p>
                        </td>
                        <td className="px-3 py-2">
                          <EstadoCelda c={c} />
                          {c.via && <p className="mt-1 max-w-[220px] text-xs text-text-3">{VIA_TEXTO[c.via]}</p>}
                        </td>
                        <td className="px-3 py-2 text-text-2">{c.origen ?? "No vino de un anuncio"}</td>
                        <td className="px-3 py-2 text-text-2">{fecha(c.ultimaConsulta)}</td>
                        <td className="px-3 py-2 text-text-2">
                          {c.ultimaCita ? `${ESTADO_CITA[c.ultimaCita.estado] ?? c.ultimaCita.estado} · ${fecha(c.ultimaCita.fecha)}` : "Nunca agendó"}
                        </td>
                        <td className="px-3 py-2 text-text-2">{c.comprado ?? (c.esCliente ? "Cliente" : "Aún no es cliente")}</td>
                        <td className="px-3 py-2 text-text-2">{c.interes ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-text-3">
                <span>
                  {nf.format(datos.lista.total)} contacto{datos.lista.total === 1 ? "" : "s"} · página {pagina} de {totalPaginas}
                </span>
                <div className="flex gap-2">
                  <Button variant="outline" disabled={pagina <= 1 || cargando} onClick={() => setPagina((p) => Math.max(1, p - 1))}>
                    Anterior
                  </Button>
                  <Button variant="outline" disabled={pagina >= totalPaginas || cargando} onClick={() => setPagina((p) => p + 1)}>
                    Siguiente
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      <p className="text-xs text-text-3">
        «Ya es cliente» = pagó en Caja o tuvo una cita realizada (las ventas sin cliente asignado no cuentan). «No agendó» = sin citas, o
        solo canceladas. «Le interesó» = lo que preguntó en el chat, el servicio del anuncio del que llegó, lo que marcó el equipo o cualquier cita que pidió. Para enviar mensajes
        usa tus <Link href="/automatizaciones" className="underline">automatizaciones</Link>.
      </p>
    </div>
  );
}
