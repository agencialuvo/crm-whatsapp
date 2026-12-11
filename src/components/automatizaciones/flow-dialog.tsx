"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect, type SearchSelectOption } from "@/components/ui/search-select";
import { apiFetch, describeError } from "@/components/negocio/api";
import { Field } from "@/components/negocio/fields";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { BIRTHDAY_DEFAULT_HOUR, adScopeOf, loyaltyHitoWarning, loyaltyMilestoneLabel, parseAdReferralConfig, type AdReferralConfig } from "@/lib/automation";
import { EXPIRY_REMINDER_DEFAULT_DAYS } from "@/lib/loyalty-expiry";
import { useLoyaltyMilestones } from "@/components/automatizaciones/use-loyalty-milestones";
import { BirthdayGraceFields, graceOf, type BirthdayGrace } from "@/components/automatizaciones/birthday-grace-fields";
import { AdTriggerPicker } from "@/components/automatizaciones/ad-trigger-picker";
import {
  flowCreateSchema,
  flowPatchSchema,
  parseTriggerConfigFor,
  type FlowTriggerType,
} from "@/lib/automation-schemas";
import {
  CREATABLE_TRIGGERS,
  BIRTHDAY_OFFSETS,
  TRIGGER_HINTS,
  hourLabel,
  isLoyaltyRewardTrigger,
  offsetOf,
  offsetOptionLabel,
  triggerLabel,
  type FlowDto,
  type StageOption,
  type TagOption,
} from "@/lib/automation-dto";

const HOUR_OPTIONS: SearchSelectOption[] = Array.from({ length: 24 }, (_, h) => ({
  value: String(h),
  label: hourLabel(h),
}));

const TRIGGER_OPTIONS: SearchSelectOption[] = CREATABLE_TRIGGERS.map((t) => ({
  value: t,
  label: triggerLabel(t),
}));

/**
 * Automatizaciones — crear un flujo o editar su nombre y las reglas de su disparador.
 *
 * El tipo de disparador se elige al crear y ya no cambia (decide qué significan los ajustes): para otro
 * tipo se crea un flujo nuevo. Valida con los mismos esquemas que la API, así que lo que el formulario
 * deja pasar el servidor lo acepta, y lo que rechaza se dice aquí, bajo su campo.
 */
export function FlowDialog({
  flow,
  stages,
  tags = [],
  onClose,
  onSaved,
}: {
  /** `null` crea un flujo nuevo. */
  flow: FlowDto | null;
  stages: StageOption[];
  /** Las etiquetas del negocio (para el disparador «Etiqueta asignada»). */
  tags?: TagOption[];
  onClose: () => void;
  onSaved: (flow: FlowDto) => void;
}) {
  const editing = flow !== null;
  const [name, setName] = useState(flow?.name ?? "");
  const [triggerType, setTriggerType] = useState<string>(flow?.triggerType ?? "");
  const [hour, setHour] = useState(
    typeof flow?.triggerConfig?.hour === "number" ? String(flow.triggerConfig.hour) : String(BIRTHDAY_DEFAULT_HOUR)
  );
  const [daysOffset, setDaysOffset] = useState(String(offsetOf(flow?.triggerConfig ?? null)));
  // Margen de `{{vigencia}}` (saludo de cumpleaños): apagado por defecto.
  const [grace, setGrace] = useState<BirthdayGrace>(graceOf(flow?.triggerConfig ?? null));
  const [stageId, setStageId] = useState(
    typeof flow?.triggerConfig?.toStageId === "string" ? flow.triggerConfig.toStageId : ""
  );
  // `tag_added`: a qué etiqueta reacciona (vacío = cualquiera). `loyalty_reward_unlocked`: a qué premio (vacío = cualquiera).
  const [tagId, setTagId] = useState(typeof flow?.triggerConfig?.tagId === "string" ? flow.triggerConfig.tagId : "");
  const [stamps, setStamps] = useState(typeof flow?.triggerConfig?.stamps === "number" ? String(flow.triggerConfig.stamps) : "");
  // `loyalty_stamp_earned`: «N o más» (el exacto usa `stamps`, igual que el premio).
  // `loyalty_reward_expiring`: cuántos días antes del vencimiento avisa (vacío = 3).
  const [daysBefore, setDaysBefore] = useState(typeof flow?.triggerConfig?.daysBefore === "number" ? String(flow.triggerConfig.daysBefore) : "");
  const [minStamps, setMinStamps] = useState(typeof flow?.triggerConfig?.minStamps === "number" ? String(flow.triggerConfig.minStamps) : "");
  // 047 — A qué anuncio reacciona: cualquiera, uno, un conjunto o una campaña (solo IDs; los nombres salen del catálogo).
  const [adCfg, setAdCfg] = useState<AdReferralConfig>(() => parseAdReferralConfig(flow?.triggerConfig ?? null));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Un error se va en cuanto la persona toca el campo que lo causó (no se queda en rojo ya corregido). */
  const clear = (...keys: string[]) =>
    setErrors((prev) => (keys.some((k) => k in prev) ? Object.fromEntries(Object.entries(prev).filter(([k]) => !keys.includes(k))) : prev));

  // Los tres momentos de la pantalla y, si el flujo trae otro desde la API, ese también (no se pierde al editar).
  const offsetOptions = useMemo<SearchSelectOption[]>(() => {
    const values: number[] = [...BIRTHDAY_OFFSETS];
    const current = Number(daysOffset);
    if (!values.includes(current)) values.push(current);
    return values.map((v) => ({ value: String(v), label: offsetOptionLabel(v) }));
  }, [daysOffset]);

  const stageOptions = useMemo<SearchSelectOption[]>(
    () => stages.map((s) => ({ value: s.id, label: s.name })),
    [stages]
  );

  const tagOptions = useMemo<SearchSelectOption[]>(() => tags.map((t) => ({ value: t.id, label: t.name })), [tags]);

  // «Premio de fidelidad»: los hitos reales del programa (null = no se pudieron cargar: queda el campo numérico de siempre).
  const milestones = useLoyaltyMilestones(isLoyaltyRewardTrigger(triggerType));
  const milestoneOptions = useMemo<SearchSelectOption[]>(() => {
    if (!milestones) return [];
    const opts = milestones.map((m) => ({ value: String(m.stamps), label: loyaltyMilestoneLabel(m) }));
    // El hito ya guardado que el programa dejó de tener se conserva visible (con su aviso), no desaparece del selector.
    if (stamps && !opts.some((o) => o.value === stamps)) opts.push({ value: stamps, label: `Sello ${stamps} · (ya no existe)` });
    return opts;
  }, [milestones, stamps]);
  const hitoWarning = milestones ? loyaltyHitoWarning(stamps.trim() ? Number(stamps) : null, milestones) : null;

  /** Los ajustes del disparador tal como los espera la API (`null` si no hay ninguno). */
  function buildConfig(): Record<string, unknown> | null {
    if (triggerType === "birthday") return { hour: Number(hour), daysOffset: Number(daysOffset), ...(grace ?? {}) };
    if (triggerType === "stage_changed" && stageId) return { toStageId: stageId };
    if (triggerType === "ad_referral" && adScopeOf(adCfg).level !== "any") return { ...adCfg };
    if (triggerType === "tag_added" && tagId) return { tagId };
    if ((triggerType === "loyalty_reward_unlocked" || triggerType === "loyalty_reward_redeemed") && stamps.trim()) return { stamps: Number(stamps) };
    if (triggerType === "loyalty_reward_expiring" && (stamps.trim() || daysBefore.trim())) {
      return { ...(stamps.trim() && { stamps: Number(stamps) }), ...(daysBefore.trim() && { daysBefore: Number(daysBefore) }) };
    }
    if (triggerType === "loyalty_stamp_earned" && (stamps.trim() || minStamps.trim())) {
      return { ...(stamps.trim() && { stamps: Number(stamps) }), ...(minStamps.trim() && { minStamps: Number(minStamps) }) };
    }
    return null;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const triggerConfig = buildConfig();
    const found: Record<string, string> = {};

    if (!editing && !triggerType) found.triggerType = "Elige cuándo se activa el flujo";
    const schema = editing
      ? flowPatchSchema.safeParse({ name, triggerConfig })
      : flowCreateSchema.safeParse({ name, triggerType, triggerConfig });
    if (!schema.success) {
      for (const issue of schema.error.issues) {
        const key = String(issue.path[0] ?? "_");
        if (!(key in found)) found[key] = issue.message;
      }
    }
    if (triggerType && (CREATABLE_TRIGGERS as readonly string[]).includes(triggerType)) {
      const cfg = parseTriggerConfigFor(triggerType as FlowTriggerType, triggerConfig);
      if (!cfg.ok) found.triggerConfig = cfg.message;
    }
    setErrors(found);
    if (Object.keys(found).length > 0 || !schema.success) return;

    setBusy(true);
    try {
      const { flow: saved } = await apiFetch<{ flow: FlowDto }>(
        editing ? `/api/automations/${flow.id}` : "/api/automations",
        { method: editing ? "PATCH" : "POST", json: schema.data }
      );
      onSaved(saved);
    } catch (err) {
      setFormError(describeError(err));
      setBusy(false);
    }
  }

  const hint = (CREATABLE_TRIGGERS as readonly string[]).includes(triggerType)
    ? TRIGGER_HINTS[triggerType as keyof typeof TRIGGER_HINTS]
    : null;

  return (
    <Modal
      title={editing ? "Editar flujo" : "Nuevo flujo"}
      description={
        editing
          ? "Cambia el nombre o las reglas de cuándo se activa."
          : "Un flujo es una secuencia de pasos que se ejecuta sola cuando pasa algo con un cliente."
      }
      onClose={onClose}
      busy={busy}
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Nombre" required htmlFor="flow-name" error={errors.name}>
          <Input
            id="flow-name"
            value={name}
            maxLength={120}
            placeholder="Ej.: Seguimiento a clientes nuevos"
            autoComplete="off"
            aria-invalid={!!errors.name}
            disabled={busy}
            onChange={(e) => {
              setName(e.target.value);
              clear("name");
            }}
          />
        </Field>

        <Field
          label="Se activa cuando"
          required
          htmlFor="flow-trigger"
          error={errors.triggerType}
          hint={editing ? "El tipo de disparador no se puede cambiar: crea otro flujo si lo necesitas." : (hint ?? undefined)}
        >
          {editing ? (
            <p id="flow-trigger" className="rounded-md border bg-subtle px-3 py-2 text-sm">
              {triggerLabel(triggerType)}
            </p>
          ) : (
            <SearchSelect
              id="flow-trigger"
              value={triggerType}
              onChange={(v) => {
                setTriggerType(v);
                clear("triggerType", "triggerConfig");
              }}
              options={TRIGGER_OPTIONS}
              placeholder="Elige un disparador"
              searchPlaceholder="Buscar disparador…"
              ariaLabel="Disparador del flujo"
              invalid={!!errors.triggerType}
              disabled={busy}
            />
          )}
        </Field>

        {triggerType === "birthday" && (
          <Field
            label="Momento del envío"
            htmlFor="flow-offset"
            error={errors.triggerConfig}
            hint="Para avisos previos (un descuento, un recordatorio), elige cuántos días antes sale el mensaje."
          >
            <SearchSelect
              id="flow-offset"
              value={daysOffset}
              onChange={(v) => {
                setDaysOffset(v);
                clear("triggerConfig");
              }}
              options={offsetOptions}
              searchPlaceholder="Buscar momento…"
              ariaLabel="Momento del envío"
              disabled={busy}
            />
          </Field>
        )}

        {triggerType === "birthday" && (
          <BirthdayGraceFields
            idPrefix="flow-grace"
            grace={grace}
            disabled={busy}
            onChange={(g) => {
              setGrace(g);
              clear("triggerConfig");
            }}
          />
        )}

        {triggerType === "birthday" && (
          <Field
            label="Hora del saludo"
            htmlFor="flow-hour"
            error={errors.triggerConfig}
            hint="Hora local de tu negocio, el día en que sale el mensaje."
          >
            <SearchSelect
              id="flow-hour"
              value={hour}
              onChange={(v) => {
                setHour(v);
                clear("triggerConfig");
              }}
              options={HOUR_OPTIONS}
              searchPlaceholder="Buscar hora…"
              ariaLabel="Hora del saludo"
              disabled={busy}
            />
          </Field>
        )}

        {triggerType === "ad_referral" && (
          <Field
            label="Anuncio, conjunto o campaña"
            htmlFor="flow-ad"
            error={errors.triggerConfig}
            hint="Elige una campaña o un conjunto para que se active con cualquiera de sus anuncios, o un anuncio concreto. Sin elegir, se activa con cualquier anuncio."
          >
            <AdTriggerPicker
              id="flow-ad"
              value={adCfg}
              onChange={(cfg) => {
                setAdCfg(cfg);
                clear("triggerConfig");
              }}
              invalid={!!errors.triggerConfig}
              disabled={busy}
            />
          </Field>
        )}

        {triggerType === "stage_changed" && (
          <Field
            label="Etapa"
            htmlFor="flow-stage"
            error={errors.triggerConfig}
            hint={
              stages.length === 0
                ? "No se pudieron cargar las etapas: el flujo se activará con cualquier cambio."
                : "Elige una etapa, o déjalo en «Cualquier etapa» para que se active con cada cambio."
            }
          >
            <SearchSelect
              id="flow-stage"
              value={stageId}
              onChange={(v) => {
                setStageId(v);
                clear("triggerConfig");
              }}
              options={stageOptions}
              emptyLabel="Cualquier etapa"
              searchPlaceholder="Buscar etapa…"
              ariaLabel="Etapa que activa el flujo"
              disabled={busy}
            />
          </Field>
        )}

        {triggerType === "tag_added" && (
          <Field
            label="Etiqueta"
            htmlFor="flow-tag"
            error={errors.triggerConfig}
            hint="Elige una etiqueta, o déjalo en «Cualquier etiqueta» para que se active con todas."
          >
            <SearchSelect
              id="flow-tag"
              value={tagId}
              onChange={(v) => {
                setTagId(v);
                clear("triggerConfig");
              }}
              options={tagOptions}
              emptyLabel="Cualquier etiqueta"
              searchPlaceholder="Buscar etiqueta…"
              ariaLabel="Etiqueta que activa el flujo"
              disabled={busy}
            />
          </Field>
        )}

        {triggerType === "loyalty_stamp_earned" && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Exactamente en el sello"
              htmlFor="flow-stamp-exact"
              error={errors.triggerConfig}
              hint="Solo cuando la tarjeta llega a esos sellos (por ejemplo 3). Vacío: en cualquier sello."
            >
              <Input
                id="flow-stamp-exact"
                inputMode="numeric"
                value={stamps}
                maxLength={4}
                placeholder="Cualquiera"
                disabled={busy}
                onChange={(e) => {
                  setStamps(e.target.value.replace(/\D/g, ""));
                  clear("triggerConfig");
                }}
              />
            </Field>
            <Field
              label="Desde el sello"
              htmlFor="flow-stamp-min"
              hint="Con cada sello a partir de ese número. Vacío: desde el primero."
            >
              <Input
                id="flow-stamp-min"
                inputMode="numeric"
                value={minStamps}
                maxLength={4}
                placeholder="Desde el primero"
                disabled={busy}
                onChange={(e) => {
                  setMinStamps(e.target.value.replace(/\D/g, ""));
                  clear("triggerConfig");
                }}
              />
            </Field>
          </div>
        )}

        {triggerType === "loyalty_reward_expiring" && (
          <Field
            label="Avisar (días antes de que venza)"
            htmlFor="flow-days-before"
            error={errors.triggerConfig}
            hint={`Vacío: ${EXPIRY_REMINDER_DEFAULT_DAYS} días. La vigencia de cada premio se define en Ajustes → Fidelización; un premio sin vigencia no vence ni avisa.`}
          >
            <Input
              id="flow-days-before"
              inputMode="numeric"
              value={daysBefore}
              maxLength={2}
              placeholder={String(EXPIRY_REMINDER_DEFAULT_DAYS)}
              disabled={busy}
              onChange={(e) => {
                setDaysBefore(e.target.value.replace(/\D/g, ""));
                clear("triggerConfig");
              }}
            />
          </Field>
        )}

        {isLoyaltyRewardTrigger(triggerType) && (
          <Field
            label="Premio (sellos)"
            htmlFor="flow-stamps"
            error={errors.triggerConfig}
            hint={
              milestones
                ? "Elige uno de los premios de tu programa de fidelidad, o «Cualquier premio» para que se active con todos."
                : "Los sellos del premio que lo activa, por ejemplo 8. Vacío: se activa con cualquier premio."
            }
          >
            {milestones ? (
              <SearchSelect
                id="flow-stamps"
                value={stamps}
                onChange={(v) => {
                  setStamps(v);
                  clear("triggerConfig");
                }}
                options={milestoneOptions}
                emptyLabel="Cualquier premio"
                searchPlaceholder="Buscar premio…"
                ariaLabel="Premio que activa el flujo"
                disabled={busy}
              />
            ) : (
              <Input
                id="flow-stamps"
                inputMode="numeric"
                value={stamps}
                maxLength={4}
                placeholder="Cualquier premio"
                aria-invalid={!!errors.triggerConfig}
                disabled={busy}
                onChange={(e) => {
                  setStamps(e.target.value.replace(/\D/g, ""));
                  clear("triggerConfig");
                }}
              />
            )}
            {hitoWarning && (
              <p role="alert" className="mt-1.5 rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
                {hitoWarning}
              </p>
            )}
          </Field>
        )}

        <ModalFooter error={formError}>
          <Button type="submit" disabled={busy}>
            {busy ? "Guardando…" : editing ? "Guardar cambios" : "Crear flujo"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
