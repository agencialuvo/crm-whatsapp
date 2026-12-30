"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Palette, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, describeError } from "@/components/negocio/api";
import { CategoryColorField, type CategoryColorValue } from "@/components/negocio/category-color-field";
import { Field } from "@/components/negocio/fields";
import { ConfirmDialog, Modal, ModalFooter } from "@/components/negocio/modal";
import { categoryKey, categoryTheme, CATEGORY_COLOR_PRESETS, normalizeHex } from "@/lib/category-color";
import { SERVICE_CATEGORY_MAX } from "@/lib/salon/schemas";
import type { CategoriesDto, CategoryDto } from "@/server/business/categories";

/**
 * Servicios → Categorías: ver cómo están, crear, ponerles color, renombrar (o unir con otra) y eliminar.
 * Una categoría es el texto con el que se agrupan los servicios; eliminarla nunca borra servicios (quedan «sin
 * categoría»). `onChanged` avisa al catálogo para que recargue sus servicios.
 */
export function CategoriesPanel({
  onChanged,
  onNotice,
}: {
  onChanged: () => void;
  onNotice: (text: string) => void;
}) {
  const [data, setData] = useState<CategoriesDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<
    { kind: "create" } | { kind: "color" | "rename" | "delete"; item: CategoryDto } | null
  >(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setData(await apiFetch<CategoriesDto>("/api/negocio/categorias"));
    } catch (err) {
      setLoadError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const total = data?.categories.length ?? 0;

  return (
    <div className="space-y-4" data-testid="categorias-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-text-3">
          Las categorías agrupan tus servicios en la Página de negocio y les dan color en Citas. Para poner un servicio
          en una categoría, elígela en el servicio; aquí las creas, las ordenas y les cambias el color.
        </p>
        <Button onClick={() => setDialog({ kind: "create" })}>
          <Plus className="h-4 w-4" aria-hidden />
          Nueva categoría
        </Button>
      </div>

      {loadError ? (
        <div className="rounded-lg border border-danger-soft bg-danger-tint p-4 text-sm text-danger-text">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void load()}>
            Reintentar
          </Button>
        </div>
      ) : data === null ? (
        <p className="text-sm text-text-3">Cargando categorías…</p>
      ) : total === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center">
          <p className="font-medium">Aún no tienes categorías</p>
          <p className="mt-1 text-sm text-text-3">
            Crea una, por ejemplo «Corte» o «Barba», y elígela al crear o editar un servicio.
          </p>
        </div>
      ) : (
        <ul className="divide-y rounded-lg border bg-card" aria-label="Categorías de servicio">
          {data.categories.map((c) => {
            const theme = categoryTheme(c.colorHex, c.colorMode);
            return (
              <li key={categoryKey(c.name)} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span
                  aria-hidden
                  className="h-8 w-8 shrink-0 rounded-md border"
                  style={{ backgroundColor: c.colorHex ? theme.bgSoft : undefined, borderColor: c.colorHex ? theme.borderAccent : undefined, borderLeftWidth: 4 }}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{c.name}</p>
                  <p className="text-xs text-text-3">
                    {c.services === 0
                      ? "Sin servicios todavía"
                      : `${c.services} ${c.services === 1 ? "servicio" : "servicios"}${c.active < c.services ? ` · ${c.active} ${c.active === 1 ? "activo" : "activos"}` : ""}`}
                    {c.colorHex ? ` · ${c.colorHex}` : " · sin color"}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "color", item: c })} aria-label={`Color de ${c.name}`}>
                    <Palette className="h-4 w-4" aria-hidden />
                    Color
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "rename", item: c })} aria-label={`Renombrar ${c.name}`}>
                    <Pencil className="h-4 w-4" aria-hidden />
                    Renombrar
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: "delete", item: c })} aria-label={`Eliminar ${c.name}`}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {data && data.uncategorized > 0 && (
        <p className="text-sm text-text-3">
          {data.uncategorized} {data.uncategorized === 1 ? "servicio no tiene" : "servicios no tienen"} categoría.
        </p>
      )}

      {dialog?.kind === "create" && (
        <CreateDialog
          existing={data?.categories ?? []}
          onClose={() => setDialog(null)}
          onDone={(next, name) => {
            setData(next);
            setDialog(null);
            onChanged();
            onNotice(`Categoría «${name}» creada. Ya puedes elegirla en tus servicios.`);
          }}
        />
      )}
      {dialog?.kind === "color" && (
        <ColorDialog
          item={dialog.item}
          onClose={() => setDialog(null)}
          onDone={(next) => {
            setData(next);
            setDialog(null);
            onChanged();
            onNotice(`Color de «${dialog.item.name}» actualizado.`);
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <RenameDialog
          item={dialog.item}
          existing={data?.categories ?? []}
          onClose={() => setDialog(null)}
          onDone={(next, result) => {
            setData(next);
            setDialog(null);
            onChanged();
            onNotice(
              result.merged
                ? `Se unieron en una sola categoría (${result.moved} ${result.moved === 1 ? "servicio" : "servicios"} movidos).`
                : "Categoría renombrada."
            );
          }}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          title={`Eliminar «${dialog.item.name}»`}
          message={
            dialog.item.services > 0
              ? `Sus ${dialog.item.services} ${dialog.item.services === 1 ? "servicio quedará" : "servicios quedarán"} sin categoría. No se borra ningún servicio ni cita.`
              : "La categoría no tiene servicios; solo se quita de la lista."
          }
          confirmLabel="Eliminar categoría"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const item = dialog.item;
            const next = await apiFetch<CategoriesDto>("/api/negocio/categorias", { method: "DELETE", json: { name: item.name } });
            setData(next);
            onChanged();
            onNotice(`Categoría «${item.name}» eliminada.`);
          }}
        />
      )}
    </div>
  );
}

function CreateDialog({
  existing,
  onClose,
  onDone,
}: {
  existing: CategoryDto[];
  onClose: () => void;
  onDone: (next: CategoriesDto, name: string) => void;
}) {
  const [name, setName] = useState("");
  const [color, setColor] = useState<CategoryColorValue>({ hex: CATEGORY_COLOR_PRESETS[1], mode: "soft" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = name.replace(/\s+/g, " ").trim();
  const duplicate = clean !== "" && existing.some((c) => categoryKey(c.name) === categoryKey(clean));
  const hex = normalizeHex(color.hex);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!clean || duplicate || !hex) return;
    setBusy(true);
    setError(null);
    try {
      const next = await apiFetch<CategoriesDto>("/api/negocio/categorias", {
        method: "POST",
        json: { name: clean, colorHex: hex, colorMode: color.mode },
      });
      onDone(next, clean);
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="Nueva categoría" description="Elige un nombre y un color. Después la eliges en tus servicios." onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Nombre" required htmlFor="cat-name" error={duplicate ? `Ya existe «${clean}»` : undefined}>
          <Input id="cat-name" value={name} maxLength={SERVICE_CATEGORY_MAX} placeholder="Corte" onChange={(e) => setName(e.target.value)} disabled={busy} autoFocus />
        </Field>
        <Field label="Color" htmlFor="cat-color" hint="Así se pintan sus citas en Citas.">
          <div id="cat-color">
            <CategoryColorField category={clean} value={color} onChange={setColor} disabled={busy} />
          </div>
        </Field>
        <ModalFooter error={error}>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || !clean || duplicate || !hex}>
            {busy ? "Guardando…" : "Crear categoría"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

function ColorDialog({ item, onClose, onDone }: { item: CategoryDto; onClose: () => void; onDone: (next: CategoriesDto) => void }) {
  const [color, setColor] = useState<CategoryColorValue>({ hex: item.colorHex, mode: item.colorMode });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hex = normalizeHex(color.hex);
  const invalid = color.hex !== null && hex === null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (invalid) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/negocio/categorias-color", { method: "PUT", json: { name: item.name, colorHex: hex, colorMode: color.mode } });
      onDone(await apiFetch<CategoriesDto>("/api/negocio/categorias"));
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Color de «${item.name}»`} description="Vale para todos los servicios de la categoría." onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <CategoryColorField category={item.name} value={color} onChange={setColor} disabled={busy} />
        <ModalFooter error={error}>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || invalid}>
            {busy ? "Guardando…" : "Guardar color"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}

function RenameDialog({
  item,
  existing,
  onClose,
  onDone,
}: {
  item: CategoryDto;
  existing: CategoryDto[];
  onClose: () => void;
  onDone: (next: CategoriesDto, result: { moved: number; merged: boolean }) => void;
}) {
  const [name, setName] = useState(item.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clean = name.replace(/\s+/g, " ").trim();
  const other = useMemo(
    () => existing.find((c) => categoryKey(c.name) === categoryKey(clean) && categoryKey(c.name) !== categoryKey(item.name)),
    [existing, clean, item.name]
  );
  const unchanged = clean === item.name;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!clean || unchanged) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<CategoriesDto & { moved: number; merged: boolean }>("/api/negocio/categorias", {
        method: "PATCH",
        json: { name: item.name, newName: clean },
      });
      onDone({ categories: res.categories, uncategorized: res.uncategorized }, { moved: res.moved, merged: res.merged });
    } catch (err) {
      setError(describeError(err));
      setBusy(false);
    }
  }

  return (
    <Modal title={`Renombrar «${item.name}»`} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Nuevo nombre" required htmlFor="cat-rename" hint="Cambia en todos sus servicios y en la Página de negocio.">
          <Input id="cat-rename" value={name} maxLength={SERVICE_CATEGORY_MAX} onChange={(e) => setName(e.target.value)} disabled={busy} autoFocus />
        </Field>
        {other && (
          <p role="status" className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-sm text-warning-text">
            Ya existe «{other.name}». Si continúas, las dos se unen en una sola y se queda con el color de «{other.name}».
          </p>
        )}
        <ModalFooter error={error}>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || !clean || unchanged}>
            {busy ? "Guardando…" : other ? "Unir categorías" : "Guardar nombre"}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
