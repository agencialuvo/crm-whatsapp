"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { FilterSelect } from "@/components/ui/filter-select";
import { Input } from "@/components/ui/input";
import { apiFetch, describeError } from "@/components/negocio/api";
import { LIMITES_CAMPANA, PROPOSITO_TEXTO, PROPOSITOS, duracionEstimadaMin, type CampanaDto, type Proposito } from "@/lib/segments/campana";
import type { Filtros } from "@/lib/segments/filtros";

const INTERVALOS = [
  { value: "60", label: "Cada 1 minuto" },
  { value: "300", label: "Cada 5 minutos" },
  { value: "900", label: "Cada 15 minutos" },
  { value: "1800", label: "Cada 30 minutos" },
  { value: "3600", label: "Cada hora" },
];

const ENFRIAMIENTOS = [
  { value: "0", label: "Sin enfriamiento (no recomendado)" },
  { value: "3", label: "3 días" },
  { value: "7", label: "7 días" },
  { value: "14", label: "14 días" },
  { value: "30", label: "30 días" },
];

/**
 * Crea un BORRADOR de campaña con los filtros de la vista previa. Guardar el borrador calcula y guarda a quién se le
 * escribiría, pero NO envía nada: eso solo pasa cuando la persona pulsa «Lanzar» en la pantalla de campañas.
 */
export function CampaignCreateForm({
  filtros,
  listos,
  onCancel,
  onCreated,
}: {
  filtros: Filtros;
  /** Cuántos están listos hoy con estos filtros (para estimar cuánto tardaría). */
  listos: number;
  onCancel: () => void;
  onCreated: (c: CampanaDto) => void;
}) {
  const [flujos, setFlujos] = useState<{ id: string; nombre: string }[] | null>(null);
  const [nombre, setNombre] = useState("");
  const [flujoId, setFlujoId] = useState("");
  const [proposito, setProposito] = useState<Proposito>("seguimiento");
  const [exigir, setExigir] = useState(false);
  const [lote, setLote] = useState("10");
  const [intervalo, setIntervalo] = useState("300");
  const [tope, setTope] = useState(String(LIMITES_CAMPANA.maxDestinatarios.defecto));
  const [enfriamiento, setEnfriamiento] = useState(String(LIMITES_CAMPANA.enfriamientoDias.defecto));
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ flujos: { id: string; nombre: string }[] }>("/api/segmentos/campanas/opciones")
      .then((r) => setFlujos(r.flujos))
      .catch(() => setFlujos([]));
  }, []);

  const n = (v: string, d: number) => (Number.isFinite(Number(v)) && v.trim() !== "" ? Math.trunc(Number(v)) : d);
  const loteN = Math.min(LIMITES_CAMPANA.lote.max, Math.max(LIMITES_CAMPANA.lote.min, n(lote, 10)));
  const topeN = Math.min(LIMITES_CAMPANA.maxDestinatarios.max, Math.max(LIMITES_CAMPANA.maxDestinatarios.min, n(tope, 500)));
  const aEnviar = Math.min(listos, topeN);
  const minutos = duracionEstimadaMin(aEnviar, loteN, n(intervalo, 300));

  async function crear() {
    setEnviando(true);
    setError(null);
    try {
      const r = await apiFetch<{ campana: CampanaDto }>("/api/segmentos/campanas", {
        method: "POST",
        json: {
          nombre: nombre.trim(),
          flujoId,
          filtros,
          proposito,
          exigirConsentimiento: proposito === "promocion" ? true : exigir,
          maxDestinatarios: topeN,
          loteTamano: loteN,
          intervaloSegundos: n(intervalo, 300),
          enfriamientoDias: n(enfriamiento, LIMITES_CAMPANA.enfriamientoDias.defecto),
        },
      });
      onCreated(r.campana);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <section className="space-y-4 rounded-lg border bg-card p-4" aria-label="Crear campaña" data-testid="campana-form">
      <div>
        <h3 className="text-sm font-bold">Crear campaña con estos filtros</h3>
        <p className="mt-0.5 text-xs text-text-3">
          Se guarda como borrador con la lista de a quién se le escribiría. <strong>No se envía nada</strong> hasta que la lances.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-semibold">Nombre</span>
          <Input value={nombre} maxLength={LIMITES_CAMPANA.nombre.max} onChange={(e) => setNombre(e.target.value)} placeholder="Ej. Reactivar a quien preguntó por Barba" />
        </label>
        <div className="space-y-1 text-sm">
          <span className="font-semibold">Mensaje (flujo manual)</span>
          <FilterSelect
            ariaLabel="Flujo que envía el mensaje"
            placeholder={flujos === null ? "Cargando…" : flujos.length === 0 ? "No hay flujos manuales encendidos" : "Elige el flujo"}
            options={(flujos ?? []).map((f) => ({ value: f.id, label: f.nombre }))}
            value={flujoId}
            onChange={setFlujoId}
            className="w-full"
          />
          {flujos?.length === 0 && <p className="text-xs text-text-3">Crea en Automatizaciones un flujo «Manual» con tu plantilla aprobada y enciéndelo.</p>}
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">¿Qué tipo de mensaje es?</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {PROPOSITOS.map((p) => (
            <label key={p} className={`flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm ${proposito === p ? "border-brand bg-brand-soft" : "hover:bg-subtle"}`}>
              <input type="radio" name="proposito" className="mt-1" checked={proposito === p} onChange={() => setProposito(p)} />
              <span>
                <span className="font-semibold">{PROPOSITO_TEXTO[p].titulo}</span>
                <span className="block text-xs text-text-3">{PROPOSITO_TEXTO[p].detalle}</span>
              </span>
            </label>
          ))}
        </div>
        {proposito === "seguimiento" ? (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={exigir} onChange={(e) => setExigir(e.target.checked)} />
            <span>
              Escribir solo a quien aceptó recibir mensajes de WhatsApp
              <span className="block text-xs text-text-3">Opcional en un seguimiento. Se registra en la ficha del contacto.</span>
            </span>
          </label>
        ) : (
          <p className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
            Una promoción solo le llega a quien aceptó recibir mensajes de WhatsApp. Quien no lo aceptó queda fuera, con su motivo.
          </p>
        )}
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1 text-sm">
          <span className="font-semibold">Máximo de personas</span>
          <Input inputMode="numeric" value={tope} onChange={(e) => setTope(e.target.value.replace(/\D/g, ""))} />
          <span className="block text-xs text-text-3">De {LIMITES_CAMPANA.maxDestinatarios.min} a {LIMITES_CAMPANA.maxDestinatarios.max}.</span>
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-semibold">Personas por tanda</span>
          <Input inputMode="numeric" value={lote} onChange={(e) => setLote(e.target.value.replace(/\D/g, ""))} />
          <span className="block text-xs text-text-3">De {LIMITES_CAMPANA.lote.min} a {LIMITES_CAMPANA.lote.max}.</span>
        </label>
        <div className="space-y-1 text-sm">
          <span className="font-semibold">Ritmo</span>
          <FilterSelect ariaLabel="Ritmo" placeholder="Cada 5 minutos" searchable={false} clearable={false} defaultValue="300" options={INTERVALOS} value={intervalo} onChange={(v) => setIntervalo(v || "300")} className="w-full" />
        </div>
      </div>

      <div className="space-y-1 text-sm">
        <span className="font-semibold">No repetir a quien ya recibió otra campaña</span>
        <FilterSelect
          ariaLabel="Enfriamiento entre campañas"
          placeholder="7 días"
          searchable={false}
          clearable={false}
          defaultValue={String(LIMITES_CAMPANA.enfriamientoDias.defecto)}
          options={ENFRIAMIENTOS}
          value={enfriamiento}
          onChange={(v) => setEnfriamiento(v || String(LIMITES_CAMPANA.enfriamientoDias.defecto))}
          className="w-full sm:w-72"
        />
        <span className="block text-xs text-text-3">
          Cuida la salud de tu número. Antes de cada tanda se vuelve a mirar si la persona ya agendó, pagó, se dio de baja o recibió otra campaña, y entonces no se le escribe.
        </span>
      </div>

      <p className="text-xs text-text-3" data-testid="campana-estimado">
        Hoy hay {listos} lista{listos === 1 ? "" : "s"} con estos filtros. Con este ritmo, escribirle a {aEnviar} {aEnviar === 1 ? "persona" : "personas"} tardaría
        {minutos === 0 ? " menos de un minuto." : ` unos ${minutos} min.`}
      </p>

      {error && (
        <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void crear()} disabled={enviando || nombre.trim() === "" || flujoId === ""}>
          {enviando ? "Guardando…" : "Guardar borrador"}
        </Button>
        <Button variant="outline" onClick={onCancel} disabled={enviando}>
          Cancelar
        </Button>
      </div>
    </section>
  );
}
