"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, describeError } from "@/components/negocio/api";
import { MediaImageField } from "@/components/medios/media-field";
import type { ImagenElegida } from "@/components/medios/media-picker";
import { CatalogGalleryField, galleryChanged } from "@/components/negocio/catalog-gallery-field";
import { DurationInput, Field, fieldErrors, MoneyInput, toInt } from "@/components/negocio/fields";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { StaffSelect, staffIdsToSend, type StaffOption } from "@/components/negocio/staff-select";
import { parseMoneyToCents } from "@/lib/money";
import { ServiceMultiSelect } from "@/components/settings/service-multi-select";
import { centsToInput, durationLabel, money } from "@/lib/salon/format";
import { comboInputSchema, normalizeKeyword } from "@/lib/salon/schemas";
import type { ComboDto, ServiceDto } from "@/lib/salon/types";

/**
 * Módulo SALON — alta y edición de una oferta de publicidad pagada.
 *
 * La palabra clave se muestra NORMALIZADA mientras se escribe (MAYÚSCULAS, sin
 * acentos, espacios como «_»): lo que se ve es exactamente lo que se guarda, y
 * dos ofertas no pueden compartirla (la base lo impide; el 409 se muestra aquí).
 */
export function ComboDialog({
  item,
  currency,
  staff,
  services,
  onClose,
  onSaved,
}: {
  item: ComboDto | null;
  currency: string;
  /** Servicios del negocio para armar la oferta con ellos (opcional: la oferta también puede valer por sí sola). */
  services: ServiceDto[];
  /** Todo el equipo, para elegir quién lo da. */
  staff: StaffOption[];
  onClose: () => void;
  onSaved: (combo: ComboDto) => void;
}) {
  const [image, setImage] = useState<ImagenElegida | null>(
    item?.imageMediaId && item.imageUrl ? { id: item.imageMediaId, url: item.imageUrl } : null
  );
  // 0106 — Galería del agente (aparte de la portada). Solo se manda si cambió: así guardar otro campo no la reescribe.
  const [gallery, setGallery] = useState(item?.gallery ?? []);
  const initialGallery = item?.gallery ?? [];
  const [name, setName] = useState(item?.name ?? "");
  // Sin detallar (lo normal) lo dan todos; con la casilla se eligen uno por uno.
  const [staffEnabled, setStaffEnabled] = useState((item?.staffIds.length ?? 0) > 0);
  const [staffSelected, setStaffSelected] = useState<string[]>(item?.staffIds ?? []);
  const [description, setDescription] = useState(item?.description ?? "");
  // Armar la oferta con servicios existentes es OPCIONAL: apagado, la oferta vale por sí sola (precio y duración propios).
  const [withServices, setWithServices] = useState((item?.serviceIds.length ?? 0) > 0);
  const [serviceIds, setServiceIds] = useState<string[]>(item?.serviceIds ?? []);
  // Mientras el precio/duración no se hayan escrito a mano, siguen la suma de los servicios elegidos.
  const [priceTouched, setPriceTouched] = useState(item != null);
  const [durationTouched, setDurationTouched] = useState(item != null);
  const [price, setPrice] = useState(item ? centsToInput(item.priceCents) : "");
  const [duration, setDuration] = useState(item?.durationMinutes != null ? String(item.durationMinutes) : "");
  const [keyword, setKeyword] = useState(item?.keywordTrigger ?? "");
  const [active, setActive] = useState(item?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chosenServices = useMemo(
    () => serviceIds.map((id) => services.find((s) => s.id === id)).filter((s): s is ServiceDto => !!s),
    [serviceIds, services]
  );
  const sum = useMemo(() => {
    const fixed = chosenServices.filter((s) => s.priceMode === "fixed");
    return {
      cents: fixed.reduce((n, s) => n + s.priceCents, 0),
      minutes: chosenServices.reduce((n, s) => n + (s.durationMinutes ?? 0), 0),
      variable: chosenServices.length - fixed.length,
    };
  }, [chosenServices]);

  function changeServices(next: string[]) {
    setServiceIds(next);
    const picked = next.map((id) => services.find((s) => s.id === id)).filter((s): s is ServiceDto => !!s);
    const cents = picked.filter((s) => s.priceMode === "fixed").reduce((n, s) => n + s.priceCents, 0);
    const minutes = picked.reduce((n, s) => n + (s.durationMinutes ?? 0), 0);
    if (!priceTouched) setPrice(next.length > 0 && cents > 0 ? centsToInput(cents) : "");
    if (!durationTouched) setDuration(next.length > 0 && minutes > 0 ? String(minutes) : "");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const staffToSend = staffIdsToSend(staffEnabled, staffSelected);

    const parsed = comboInputSchema.safeParse({
      name,
      description,
      priceCents: parseMoneyToCents(price) ?? Number.NaN,
      durationMinutes: duration.trim() === "" ? null : toInt(duration),
      keywordTrigger: keyword,
      active,
      imageMediaId: image?.id ?? null,
      staffIds: staffToSend.staffIds,
      // Apagado el interruptor: `[]` quita los servicios (en un alta no hay nada que quitar).
      serviceIds: withServices ? serviceIds : [],
      ...(galleryChanged(gallery, initialGallery) && { galleryMediaIds: gallery.map((g) => g.mediaId) }),
    });
    if (!parsed.success || staffToSend.error) {
      setErrors({
        ...(parsed.success ? {} : fieldErrors(parsed.error.issues)),
        ...(staffToSend.error ? { staffIds: staffToSend.error } : {}),
      });
      return;
    }
    setErrors({});

    setBusy(true);
    try {
      const url = item ? `/api/negocio/ofertas/${item.id}` : "/api/negocio/ofertas";
      const { combo } = await apiFetch<{ combo: ComboDto }>(url, {
        method: item ? "PATCH" : "POST",
        json: parsed.data,
      });
      onSaved(combo);
    } catch (err) {
      setFormError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={item ? "Editar oferta" : "Nueva oferta"}
      description="Una oferta de publicidad pagada: varios servicios por un precio."
      onClose={onClose}
      busy={busy}
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <MediaImageField
          id="cmb-image"
          value={image}
          onChange={setImage}
          disabled={busy}
          error={errors.imageMediaId}
        />

        <CatalogGalleryField
          id="cmb-gallery"
          value={gallery}
          onChange={setGallery}
          initialIds={initialGallery.map((g) => g.mediaId)}
          disabled={busy}
          error={errors.galleryMediaIds}
        />

        <Field label="Nombre" required htmlFor="cmb-name" error={errors.name}>
          <Input
            id="cmb-name"
            value={name}
            maxLength={80}
            placeholder="Oferta Fresh"
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
          />
        </Field>

        <div className="space-y-2 rounded-md border bg-subtle px-3 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Armar con servicios existentes</p>
              <p className="text-xs text-text-3">
                Opcional. Elige los servicios que incluye; sin esto, la oferta vale por sí sola.
              </p>
            </div>
            <Switch
              checked={withServices}
              onCheckedChange={setWithServices}
              label="Armar la oferta con servicios existentes"
              disabled={busy}
            />
          </div>
          {withServices && (
            <div className="space-y-2 pt-1">
              <ServiceMultiSelect
                services={services}
                value={serviceIds}
                onChange={changeServices}
                currency={currency}
                disabled={busy}
                idPrefix="cmb-svc"
                searchPlaceholder="Buscar servicio…"
                emptyHint="Marca los servicios que incluye la oferta."
              />
              {errors.serviceIds && <p className="text-xs text-danger-text">{errors.serviceIds}</p>}
              {chosenServices.length > 0 && (
                <p className="text-xs text-text-2">
                  Suma de los servicios: <strong>{money(sum.cents, currency)}</strong>
                  {sum.minutes > 0 && <> · {durationLabel(sum.minutes)}</>}
                  {sum.variable > 0 && (
                    <> ({sum.variable} de precio variable no {sum.variable === 1 ? "suma" : "suman"})</>
                  )}
                  . El precio de la oferta lo defines tú abajo.
                </p>
              )}
            </div>
          )}
        </div>

        <StaffSelect
          staff={staff}
          enabled={staffEnabled}
          onEnabledChange={setStaffEnabled}
          selected={staffSelected}
          onChange={setStaffSelected}
          disabled={busy}
          error={errors.staffIds}
        />

        <Field label="Descripción (opcional)" htmlFor="cmb-desc" error={errors.description}>
          <Textarea
            id="cmb-desc"
            rows={3}
            value={description}
            maxLength={500}
            placeholder="Qué incluye la oferta: corte, mascarilla negra y masaje de cuello"
            onChange={(e) => setDescription(e.target.value)}
            disabled={busy}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Precio de la oferta" required htmlFor="cmb-price" error={errors.priceCents}>
            <MoneyInput
              id="cmb-price"
              value={price}
              onChange={(v) => {
                setPriceTouched(true);
                setPrice(v);
              }}
              currency={currency}
              disabled={busy}
              invalid={!!errors.priceCents}
            />
          </Field>
          <Field
            label="Duración (opcional)"
            htmlFor="cmb-duration"
            error={errors.durationMinutes}
            className="sm:col-span-2"
          >
            <DurationInput
              id="cmb-duration"
              minutes={duration}
              onChange={(v) => {
                setDurationTouched(true);
                setDuration(v);
              }}
              disabled={busy}
              invalid={!!errors.durationMinutes}
            />
          </Field>
        </div>

        <Field
          label="Palabra clave del anuncio (opcional)"
          htmlFor="cmb-keyword"
          error={errors.keywordTrigger}
          hint={
            keyword.trim()
              ? `Se guardará como: ${normalizeKeyword(keyword) || "—"}`
              : "El texto que trae el mensaje desde Meta o TikTok, p. ej. OFERTA_FRESH. Única por oferta."
          }
        >
          <Input
            id="cmb-keyword"
            value={keyword}
            maxLength={60}
            placeholder="OFERTA_FRESH"
            autoCapitalize="characters"
            className="font-mono"
            onChange={(e) => setKeyword(e.target.value)}
            disabled={busy}
          />
        </Field>

        <div className="flex items-center justify-between rounded-md border bg-subtle px-3 py-2.5">
          <div>
            <p className="text-sm font-medium">Oferta vigente</p>
            <p className="text-xs text-text-3">Una oferta desactivada no aparece en la caja.</p>
          </div>
          <Switch checked={active} onCheckedChange={setActive} label="Oferta activa" disabled={busy} />
        </div>

        <ModalFooter error={formError}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Guardando…" : item ? "Guardar cambios" : "Crear oferta"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
