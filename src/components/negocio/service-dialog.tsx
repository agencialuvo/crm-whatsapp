"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { clampPercent } from "@/lib/percent";
import { ComboboxInput } from "@/components/ui/combobox-input";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { apiFetch, describeError } from "@/components/negocio/api";
import { MediaImageField } from "@/components/medios/media-field";
import type { ImagenElegida } from "@/components/medios/media-picker";
import { CatalogGalleryField, galleryChanged } from "@/components/negocio/catalog-gallery-field";
import { CategoryColorField, type CategoryColorValue } from "@/components/negocio/category-color-field";
import { categoryKey, normalizeHex, type CategoryColorMode } from "@/lib/category-color";
import { DurationInput, Field, fieldErrors, MoneyInput, toInt } from "@/components/negocio/fields";
import { Modal, ModalFooter } from "@/components/negocio/modal";
import { StaffSelect, staffIdsToSend, type StaffOption } from "@/components/negocio/staff-select";
import { parseMoneyToCents } from "@/lib/money";
import { centsToInput } from "@/lib/salon/format";
import { SERVICE_CATEGORY_MAX, serviceInputSchema, type PriceMode } from "@/lib/salon/schemas";
import type { ServiceDto } from "@/lib/salon/types";

/**
 * Módulo SALON — alta y edición de un servicio. Valida con el MISMO esquema
 * Zod que la API: lo que este formulario deja pasar es lo que el servidor
 * acepta; si el servidor rechaza algo (p. ej. un nombre repetido a futuro), el
 * mensaje aparece en el diálogo sin perder lo escrito.
 */
export function ServiceDialog({
  item,
  currency,
  staff,
  categories = [],
  extraOptions = [],
  onClose,
  onSaved,
}: {
  item: ServiceDto | null;
  currency: string;
  /** Las categorías que ya se usan en el catálogo (sugerencias; se puede escribir una nueva). */
  categories?: string[];
  /** Los servicios activos del catálogo: de ahí se eligen los «Extras disponibles» (el propio servicio no se ofrece). */
  extraOptions?: { id: string; name: string }[];
  /** Todo el equipo, para elegir quién lo da. */
  staff: StaffOption[];
  onClose: () => void;
  onSaved: (service: ServiceDto) => void;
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
  const [category, setCategory] = useState(item?.category ?? "");
  // 0128 — Color de la categoría en la agenda. Es de la CATEGORÍA (todos sus servicios): se carga la que ya tiene y
  // solo se guarda si se tocó aquí.
  const [categoryColors, setCategoryColors] = useState<Map<string, { hex: string; mode: CategoryColorMode }>>(new Map());
  const [catColor, setCatColor] = useState<CategoryColorValue>({ hex: null, mode: "soft" });
  const [catColorDirty, setCatColorDirty] = useState(false);
  useEffect(() => {
    let alive = true;
    apiFetch<{ categories: { name: string; colorHex: string; colorMode: CategoryColorMode }[] }>("/api/negocio/categorias-color")
      .then((r) => {
        if (!alive) return;
        setCategoryColors(new Map(r.categories.map((c) => [categoryKey(c.name), { hex: c.colorHex, mode: c.colorMode }])));
      })
      // Sin el color la agenda se ve neutra; guardar el servicio no depende de esto.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  // Al cambiar de categoría (o al llegar los colores) se muestra el color de ESA categoría, salvo que ya se esté editando.
  useEffect(() => {
    if (catColorDirty) return;
    const found = category.trim() ? categoryColors.get(categoryKey(category)) : undefined;
    setCatColor(found ? { hex: found.hex, mode: found.mode } : { hex: null, mode: "soft" });
  }, [category, categoryColors, catColorDirty]);
  const [bookingAction, setBookingAction] = useState<"book" | "whatsapp">(item?.bookingAction ?? "book");
  const [extraIds, setExtraIds] = useState<string[]>(item?.extraIds ?? []);
  const [priceMode, setPriceMode] = useState<PriceMode>(item?.priceMode ?? "fixed");
  // Con precio variable el precio es solo una referencia; en 0 (sin referencia) el campo queda vacío.
  const [price, setPrice] = useState(item && !(item.priceMode === "variable" && item.priceCents === 0) ? centsToInput(item.priceCents) : "");
  const [duration, setDuration] = useState(item?.durationMinutes != null ? String(item.durationMinutes) : "");
  const [commission, setCommission] = useState(item?.defaultCommissionPercentage?.toString() ?? "");
  // La comisión solo se pide si se marca; al editar, viene marcada si el servicio ya tenía una.
  const [withCommission, setWithCommission] = useState(item?.defaultCommissionPercentage != null);
  const [active, setActive] = useState(item?.active ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const staffToSend = staffIdsToSend(staffEnabled, staffSelected);

    const cents = parseMoneyToCents(price);
    const variable = priceMode === "variable";
    const parsed = serviceInputSchema.safeParse({
      name,
      description,
      category,
      // Variable: el precio es opcional (referencia); vacío = 0.
      priceCents: variable && price.trim() === "" ? 0 : (cents ?? Number.NaN),
      priceMode,
      bookingAction,
      extraIds,
      durationMinutes: duration.trim() === "" ? null : toInt(duration),
      defaultCommissionPercentage: withCommission && commission.trim() !== "" ? toInt(commission) : null,
      active,
      imageMediaId: image?.id ?? null,
      staffIds: staffToSend.staffIds,
      ...(galleryChanged(gallery, initialGallery) && { galleryMediaIds: gallery.map((g) => g.mediaId) }),
    });
    if (!parsed.success || staffToSend.error) {
      setErrors({
        ...(parsed.success ? {} : fieldErrors(parsed.error.issues)),
        ...(staffToSend.error ? { staffIds: staffToSend.error } : {}),
      });
      return;
    }
    // Color de la categoría: o vacío, o un HEX completo y válido.
    const colorRaw = catColor.hex;
    const colorHex = colorRaw === null ? null : normalizeHex(colorRaw);
    if (catColorDirty && category.trim() && colorRaw !== null && colorHex === null) {
      setErrors({ categoryColor: "Escribe un color válido, por ejemplo #1D4ED8." });
      return;
    }
    setErrors({});

    setBusy(true);
    try {
      const url = item ? `/api/negocio/servicios/${item.id}` : "/api/negocio/servicios";
      const { service } = await apiFetch<{ service: ServiceDto }>(url, {
        method: item ? "PATCH" : "POST",
        json: parsed.data,
      });
      if (catColorDirty && category.trim()) {
        await apiFetch("/api/negocio/categorias-color", {
          method: "PUT",
          json: { name: category, colorHex, colorMode: catColor.mode },
        });
      }
      onSaved(service);
    } catch (err) {
      setFormError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title={item ? "Editar servicio" : "Nuevo servicio"}
      description="Lo que ofreces en el mostrador, con su precio y cuánto tarda."
      onClose={onClose}
      busy={busy}
    >
      <form onSubmit={submit} noValidate className="space-y-4">
        <MediaImageField
          id="srv-image"
          value={image}
          onChange={setImage}
          disabled={busy}
          error={errors.imageMediaId}
        />

        <CatalogGalleryField
          id="srv-gallery"
          value={gallery}
          onChange={setGallery}
          initialIds={initialGallery.map((g) => g.mediaId)}
          disabled={busy}
          error={errors.galleryMediaIds}
        />

        <Field label="Nombre" required htmlFor="srv-name" error={errors.name}>
          <Input
            id="srv-name"
            value={name}
            maxLength={80}
            placeholder="Corte clásico"
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
          />
        </Field>

        <Field label="Categoría (opcional)" htmlFor="srv-category" error={errors.category} hint="Agrupa los servicios en tu Página de negocio (por ejemplo «Corte» o «Barba»). Elige una existente o escribe una nueva.">
          <ComboboxInput
            id="srv-category"
            value={category}
            onChange={setCategory}
            options={categories.map((c) => ({ value: c }))}
            maxLength={SERVICE_CATEGORY_MAX}
            placeholder="Sin categoría"
            disabled={busy}
            invalid={!!errors.category}
            newHint="Categoría nueva: se creará al guardar."
          />
        </Field>

        <Field
          label="Color en la agenda"
          htmlFor="srv-category-color"
          error={errors.categoryColor}
          hint={
            category.trim()
              ? `Las citas de la categoría «${category.trim()}» se pintan con este color en Citas (Por equipo y calendario). Vale para todos sus servicios.`
              : "Elige primero una categoría: el color es de la categoría, no de cada servicio."
          }
        >
          <div id="srv-category-color">
            <CategoryColorField
              category={category}
              value={catColor}
              disabled={busy || !category.trim()}
              onChange={(next) => {
                setCatColor(next);
                setCatColorDirty(true);
              }}
            />
          </div>
        </Field>

        <StaffSelect
          staff={staff}
          enabled={staffEnabled}
          onEnabledChange={setStaffEnabled}
          selected={staffSelected}
          onChange={setStaffSelected}
          disabled={busy}
          error={errors.staffIds}
        />

        <Field label="Descripción (opcional)" htmlFor="srv-desc" error={errors.description}>
          <Textarea
            id="srv-desc"
            rows={2}
            value={description}
            maxLength={500}
            placeholder="Incluye lavado y peinado"
            onChange={(e) => setDescription(e.target.value)}
            disabled={busy}
          />
        </Field>

        {/* Solo al editar: al cargar un servicio nuevo no tiene sentido (los paquetes se arman como oferta). */}
        {item && extraOptions.some((o) => o.id !== item.id) && (
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium">Extras disponibles (opcional)</legend>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Extras disponibles">
              {extraOptions
                .filter((o) => o.id !== item?.id)
                .map((o) => {
                  const on = extraIds.includes(o.id);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={on}
                      disabled={busy}
                      onClick={() => setExtraIds((cur) => (on ? cur.filter((x) => x !== o.id) : [...cur, o.id]))}
                      className={cn(
                        "rounded-full border px-3 py-1 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        on ? "border-brand bg-brand-tint font-medium text-brand-text" : "text-text-2 hover:bg-accent hover:text-foreground"
                      )}
                    >
                      {o.name}
                    </button>
                  );
                })}
            </div>
            <p className="mt-1.5 text-xs text-text-3">Servicios que el cliente puede sumar al reservar este (con su precio y duración). Sin elegir ninguno, no se ofrecen extras.</p>
            {errors.extraIds && <p className="mt-1 text-xs text-danger-text">{errors.extraIds}</p>}
          </fieldset>
        )}

        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">¿Cómo reservan este servicio?</legend>
          <div role="radiogroup" aria-label="Modalidad de acción" className="grid grid-cols-2 gap-2">
            {(
              [
                ["book", "Agendar cita"],
                ["whatsapp", "Por WhatsApp"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={bookingAction === mode}
                disabled={busy}
                onClick={() => setBookingAction(mode)}
                className={cn(
                  "rounded-md border px-2 py-2 text-sm font-medium transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  bookingAction === mode ? "border-brand bg-brand-tint text-brand-text" : "text-text-2 hover:bg-accent hover:text-foreground"
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-text-3">
            {bookingAction === "whatsapp"
              ? "En tu Página de negocio, el botón abre WhatsApp con el nombre del servicio ya escrito."
              : "En tu Página de negocio, el botón lleva a reservar una cita."}
          </p>
        </fieldset>

        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">Tipo de precio</legend>
          <div role="radiogroup" aria-label="Tipo de precio" className="grid grid-cols-2 gap-2">
            {(
              [
                ["fixed", "Precio fijo"],
                ["variable", "Precio variable"],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={priceMode === mode}
                disabled={busy}
                onClick={() => setPriceMode(mode)}
                className={cn(
                  "rounded-md border px-2 py-2 text-sm font-medium transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  priceMode === mode
                    ? "border-brand bg-brand-tint text-brand-text"
                    : "text-text-2 hover:bg-accent hover:text-foreground"
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-text-3">
            {priceMode === "variable"
              ? "El monto se escribe al cobrar, y el agente responde «Precio a consultar» en vez de un precio."
              : "Siempre se cobra este precio."}
          </p>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={priceMode === "variable" ? "Precio de referencia (opcional)" : "Precio"}
            required={priceMode !== "variable"}
            htmlFor="srv-price"
            error={errors.priceCents}
          >
            <MoneyInput
              id="srv-price"
              value={price}
              onChange={setPrice}
              currency={currency}
              disabled={busy}
              invalid={!!errors.priceCents}
            />
          </Field>
          <Field
            label="Duración (opcional)"
            htmlFor="srv-duration"
            error={errors.durationMinutes}
            className="sm:col-span-2"
          >
            <DurationInput
              id="srv-duration"
              minutes={duration}
              onChange={setDuration}
              disabled={busy}
              invalid={!!errors.durationMinutes}
            />
          </Field>
        </div>

        <div className="space-y-2">
          <label className="flex cursor-pointer items-start gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={withCommission}
              onChange={(e) => setWithCommission(e.target.checked)}
              disabled={busy}
              className="mt-0.5 h-4 w-4 accent-primary"
            />
            <span>Definir comisión por defecto (Opcional)</span>
          </label>
          {withCommission ? (
            <Field
              label="Comisión por defecto (%)"
              htmlFor="srv-commission"
              error={errors.defaultCommissionPercentage}
              hint="Lo que se queda quien atiende, si no tiene un porcentaje propio."
              className="pl-6"
            >
              <Input
                id="srv-commission"
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                step={1}
                value={commission}
                onChange={(e) => setCommission(clampPercent(e.target.value))}
                disabled={busy}
              />
            </Field>
          ) : (
            <p className="pl-6 text-xs text-text-3">Sin comisión por defecto.</p>
          )}
        </div>

        <div className="flex items-center justify-between rounded-md border bg-subtle px-3 py-2.5">
          <div>
            <p className="text-sm font-medium">Disponible para cobrar</p>
            <p className="text-xs text-text-3">Un servicio desactivado no aparece en la caja.</p>
          </div>
          <Switch checked={active} onCheckedChange={setActive} label="Servicio activo" disabled={busy} />
        </div>

        <ModalFooter error={formError}>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Guardando…" : item ? "Guardar cambios" : "Crear servicio"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
