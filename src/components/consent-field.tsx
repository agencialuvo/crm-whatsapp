"use client";

import { SearchSelect } from "@/components/ui/search-select";
import {
  CONSENT_SOURCES,
  CONSENT_SOURCE_LABELS,
  type ConsentDto,
  type ConsentInput,
  type ConsentSource,
} from "@/lib/whatsapp-consent";

/** Estado del formulario: desmarcado por defecto; la forma solo se pide al marcarlo. */
export type ConsentValue = { accepted: boolean; source: ConsentSource | "" };

export const EMPTY_CONSENT: ConsentValue = { accepted: false, source: "" };

export function consentValueOf(dto: ConsentDto | undefined | null): ConsentValue {
  return dto?.accepted ? { accepted: true, source: dto.source ?? "" } : EMPTY_CONSENT;
}

/** Listo para mandar (`null` = falta la forma y no se puede guardar). */
export function consentPayload(v: ConsentValue): ConsentInput | null {
  if (!v.accepted) return { accepted: false };
  return v.source ? { accepted: true, source: v.source } : null;
}

/** ¿Cambió respecto a lo guardado? (para mandarlo solo si cambió). */
export function consentChanged(v: ConsentValue, saved: ConsentDto | undefined | null): boolean {
  const s = consentValueOf(saved);
  return v.accepted !== s.accepted || (v.accepted && v.source !== s.source);
}

const OPTIONS = CONSENT_SOURCES.map((s) => ({ value: s, label: CONSENT_SOURCE_LABELS[s] }));

function savedLine(saved: ConsentDto): string {
  const date = saved.at ? new Date(saved.at).toLocaleDateString("es-PE", { day: "numeric", month: "short", year: "numeric" }) : "";
  const how = saved.source ? CONSENT_SOURCE_LABELS[saved.source] : "";
  return [`Registrado el ${date}`, how, saved.byName ? `por ${saved.byName}` : ""].filter(Boolean).join(" · ");
}

/**
 * «Aceptó recibir WhatsApp». Solo se marca si el cliente lo aceptó de verdad: con esto, una automatización puede
 * escribirle primero aunque nunca haya escrito. Nunca se marca solo.
 */
export function ConsentField({
  id,
  value,
  onChange,
  saved,
  disabled,
}: {
  id: string;
  value: ConsentValue;
  onChange: (v: ConsentValue) => void;
  /** Lo guardado (para mostrar desde cuándo). */
  saved?: ConsentDto | null;
  disabled?: boolean;
}) {
  const missingSource = value.accepted && !value.source;
  return (
    <div className="space-y-2">
      <label className="flex items-start gap-2 text-sm" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={value.accepted}
          disabled={disabled}
          onChange={(e) => onChange({ accepted: e.target.checked, source: e.target.checked ? value.source : "" })}
          className="mt-0.5 accent-primary"
        />
        <span>
          Aceptó recibir WhatsApp
          <span className="block text-[11px] text-text-3">
            Márcalo solo si el cliente aceptó que le escribas. Sin esto, las automatizaciones no le escriben primero si
            no tiene un chat contigo.
          </span>
        </span>
      </label>
      {value.accepted && (
        <div className="pl-6">
          <SearchSelect
            id={`${id}-source`}
            value={value.source}
            onChange={(v) => onChange({ accepted: true, source: v as ConsentSource })}
            options={OPTIONS}
            placeholder="¿Cómo lo aceptó?"
            ariaLabel="Cómo aceptó recibir WhatsApp"
            disabled={disabled}
            invalid={missingSource}
          />
          {missingSource && <p className="mt-1 text-[11px] text-danger">Indica cómo lo aceptó.</p>}
          {saved?.accepted && !consentChanged(value, saved) && (
            <p className="mt-1 text-[11px] text-text-3">{savedLine(saved)}</p>
          )}
        </div>
      )}
    </div>
  );
}
