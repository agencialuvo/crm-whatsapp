"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ExternalLink, Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { GalleryPickerDialog, type ImagenElegida } from "@/components/medios/media-picker";
import { SortableGallery, galleryButtonClass } from "@/components/medios/sortable-gallery";
import { Field } from "@/components/negocio/fields";
import { SocialLinksEditor } from "@/components/settings/social-links-editor";
import { apiFetch, describeError } from "@/components/negocio/api";
import { ModalFooter } from "@/components/negocio/modal";
import { CopyLink } from "@/components/citas/event-types-client";
import { BusinessPageSeoTab, type SeoDraft } from "@/components/recursos/business-page-seo-tab";
import { AMENITY_OPTIONS, CHECKLIST_LIMITS, HEALTH_OPTIONS, type Checklist } from "@/lib/business-page-catalog";
import { iconForOption } from "@/components/negocio-publico/page-icons";
import {
  PAGE_BLOCKS,
  PAGE_LIMITS,
  SOCIAL_KEYS,
  effectivePrimary,
  pageFieldIssue,
  resolveServiceAction,
  type ActionMode,
  type BusinessPagePatch,
  type ServiceAction,
  type PageBlock,
  type SocialKey,
} from "@/lib/business-page";
import { overrideOrNull, type ProfileDefaults } from "@/lib/business-profile";
import type { BusinessPageRefs, BusinessPageView } from "@/server/business-page/page";
import { cn } from "@/lib/utils";

export type EditorTab = "page" | "seo";

const TABS: { id: EditorTab; label: string }[] = [
  { id: "page", label: "Página" },
  { id: "seo", label: "SEO" },
];

type Draft = {
  slug: string;
  active: boolean;
  /** Nombre propio de la página (vacío = el de la marca). */
  pageName: string;
  tagline: string;
  cover: ImagenElegida[];
  /** Id de la imagen marcada «Principal» (null = la primera). No cambia el orden. */
  primaryId: string | null;
  /** Regla general de los botones de servicio. */
  actionMode: ActionMode;
  /** Ajustes puntuales por servicio (sin entrada = «Usar ajuste del servicio»). */
  itemActions: Record<string, ServiceAction>;
  itemIds: string[];
  staffIds: string[];
  about: string;
  policies: string;
  socials: Record<SocialKey, string>;
  health: Checklist;
  amenities: Checklist;
  hidden: PageBlock[];
  seo: SeoDraft;
};

const SOCIAL_IDS = Object.keys(SOCIAL_KEYS) as SocialKey[];

function toDraft(p: BusinessPageView, df: ProfileDefaults, brandName: string, serviceIds: ReadonlySet<string>): Draft {
  return {
    slug: p.slug,
    active: p.status === "active",
    // Sin nombre propio, el campo muestra el de la marca (es el que saldrá en la página).
    pageName: p.pageName ?? brandName,
    tagline: p.tagline ?? "",
    cover: p.cover,
    primaryId: p.primaryMediaId,
    actionMode: p.actionMode,
    // Un servicio que ya no existe no deja su ajuste colgado (el servidor lo rechazaría).
    itemActions: Object.fromEntries(Object.entries(p.itemActions).filter(([id]) => serviceIds.has(id))),
    itemIds: p.itemIds,
    staffIds: p.staffIds,
    about: p.aboutText ?? df.about,
    policies: p.policiesText ?? "",
    socials: Object.fromEntries(SOCIAL_IDS.map((k) => [k, p.socials[k] ?? df.socials[k] ?? ""])) as Record<SocialKey, string>,
    health: p.healthRules,
    amenities: p.amenities,
    hidden: p.hiddenBlocks,
    seo: {
      title: p.seo.title ?? "",
      description: p.seo.description ?? "",
      summary: p.seo.summary ?? "",
      keywords: p.seo.keywords,
      image: p.seo.imageMediaId && p.seo.imageUrl ? { id: p.seo.imageMediaId, url: p.seo.imageUrl } : null,
    },
  };
}

/**
 * Aviso bajo un campo prellenado con el Perfil: «tomado del Perfil» mientras no se toque; «personalizado» si se editó, con
 * el atajo para volver al del Perfil. Editar aquí nunca cambia el Perfil: solo esta página.
 */
function SourceNote({ value, source, onReset }: { value: string; source: string; onReset: () => void }) {
  if (!source.trim()) return null;
  if (value.trim() === source.trim()) {
    return <p className="text-xs text-text-3">Tomado de tu Perfil. Puedes editarlo aquí sin cambiar tu Perfil.</p>;
  }
  return (
    <p className="text-xs text-text-3">
      Personalizado en esta página.{" "}
      <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={onReset}>
        Usar el del Perfil
      </button>
    </p>
  );
}

/** Dato base del negocio: solo lectura aquí; se edita en Perfil (una sola fuente). */
function ProfileValue({ label, value, empty = "Aún no lo has completado en tu Perfil." }: { label: string; value: string; empty?: string }) {
  return (
    <div className="space-y-1">
      <p className="text-[13px] font-medium">{label}</p>
      {value.trim() ? <p className="break-words text-sm">{value}</p> : <p className="text-xs text-text-3">{empty}</p>}
    </div>
  );
}

function ProfileLink() {
  return (
    <p className="text-xs text-text-3">
      Estos datos se toman de tu Perfil.{" "}
      <a href="/ajustes/negocio/perfil" className="underline underline-offset-2 hover:text-foreground">Editar en Perfil</a>
    </p>
  );
}

const serviceIdSet = (refs: BusinessPageRefs): ReadonlySet<string> => new Set(refs.services.map((s) => s.id));

const MODE_OPTIONS: { id: ActionMode; label: string }[] = [
  { id: "per_service", label: "Según cada servicio" },
  { id: "all_book", label: "Todos a agendar" },
  { id: "all_whatsapp", label: "Todos a WhatsApp" },
];

/** Grupo de píldoras de una sola elección (no es un desplegable nativo). */
function Pills<T extends string>({ label, value, options, onChange, size = "md" }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; size?: "sm" | "md" }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-lg bg-secondary p-1">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "rounded-md font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            size === "sm" ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-[13px]",
            value === o.id ? "bg-card text-foreground shadow-sm" : "text-text-3 hover:text-foreground"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const orNull = (s: string) => (s.trim() === "" ? null : s.trim());

function toPatch(d: Draft, df: ProfileDefaults, brandName: string): BusinessPagePatch {
  return {
    slug: d.slug.trim().toLowerCase(),
    status: d.active ? "active" : "paused",
    // Vacío o igual al de la marca = sin nombre propio (así sigue al de la marca si este cambia).
    pageName: d.pageName.trim() === "" || d.pageName.trim() === brandName ? null : d.pageName.trim(),
    tagline: orNull(d.tagline),
    coverMediaIds: d.cover.map((c) => c.id),
    primaryMediaId: effectivePrimary(d.cover.map((c) => c.id), d.primaryId),
    actionMode: d.actionMode,
    itemActions: d.itemActions,
    itemIds: d.itemIds,
    staffIds: d.staffIds,
    aboutText: overrideOrNull(d.about, df.about),
    policiesText: orNull(d.policies),
    // Las redes son las del Perfil: el servidor las guarda allí. Se manda la lista completa (vacía = quitada).
    socials: Object.fromEntries(SOCIAL_IDS.map((k) => [k, orNull(d.socials[k])])),
    healthRules: d.health,
    amenities: d.amenities,
    hiddenBlocks: d.hidden,
    seo: {
      title: orNull(d.seo.title),
      description: orNull(d.seo.description),
      summary: orNull(d.seo.summary),
      keywords: d.seo.keywords,
      imageMediaId: d.seo.image?.id ?? null,
    },
  };
}

/** Opciones rápidas (chips) + ítems propios; el orden público es el del catálogo y luego los propios. */
function ChecklistEditor({
  id,
  options,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  options: Record<string, string>;
  value: Checklist;
  onChange: (v: Checklist) => void;
  placeholder: string;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const t = draft.replace(/\s+/g, " ").trim();
    if (!t || value.custom.some((c) => c.toLowerCase() === t.toLowerCase()) || value.custom.length >= CHECKLIST_LIMITS.custom) return;
    onChange({ ...value, custom: [...value.custom, t.slice(0, CHECKLIST_LIMITS.customLength)] });
    setDraft("");
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Opciones rápidas">
        {Object.entries(options).map(([key, label]) => {
          const on = value.keys.includes(key);
          const Icon = iconForOption(key);
          return (
            <button
              key={key}
              type="button"
              aria-pressed={on}
              onClick={() => onChange({ ...value, keys: on ? value.keys.filter((k) => k !== key) : [...value.keys, key] })}
              className={cn("inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors", on ? "border-primary bg-primary text-primary-foreground" : "border-border-strong hover:border-foreground")}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
            </button>
          );
        })}
      </div>
      {value.custom.length > 0 && (
        <ul className="space-y-1.5">
          {value.custom.map((c) => (
            <li key={c} className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-sm">
              <span className="min-w-0 break-words">{c}</span>
              <Button type="button" size="sm" variant="ghost" aria-label={`Quitar ${c}`} onClick={() => onChange({ ...value, custom: value.custom.filter((x) => x !== c) })}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input
          id={id}
          aria-label="Ítem propio"
          value={draft}
          maxLength={CHECKLIST_LIMITS.customLength}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="outline" onClick={add} disabled={!draft.trim() || value.custom.length >= CHECKLIST_LIMITS.custom}>
          Agregar
        </Button>
      </div>
      <p className="text-xs text-text-3">Sin nada elegido, el bloque no aparece. Hasta {CHECKLIST_LIMITS.custom} ítems propios.</p>
    </div>
  );
}

function move<T>(list: T[], i: number, dir: -1 | 1): T[] {
  const j = i + dir;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

function Section({ title, block, d, onToggle, children }: { title: string; block?: PageBlock; d: Draft; onToggle: (b: PageBlock) => void; children: React.ReactNode }) {
  const shown = block ? !d.hidden.includes(block) : true;
  return (
    <fieldset className="space-y-3 border-t pt-4 first:border-t-0 first:pt-0">
      <div className="flex items-center justify-between gap-3">
        <legend className="text-[13px] font-bold uppercase tracking-wide text-text-3">{title}</legend>
        {block && (
          <label className="flex items-center gap-2 text-xs text-text-3">
            {shown ? "Visible" : "Oculto"}
            <Switch size="sm" checked={shown} onCheckedChange={() => onToggle(block)} label={`Mostrar «${PAGE_BLOCKS[block]}» en la página`} />
          </label>
        )}
      </div>
      {children}
    </fieldset>
  );
}

/**
 * El editor de la Página de negocio, SIN marco: vive en el panel de «Recursos» (misma página que el listado). Cada bloque
 * tiene su interruptor «Visible»; aun visible, un bloque sin datos no aparece en la página pública. Avisa si hay cambios
 * sin guardar.
 */
export function BusinessPageEditor({
  page,
  refs,
  origin,
  onSaved,
  onDirtyChange,
  tab = "page",
  onTabChange,
}: {
  page: BusinessPageView;
  refs: BusinessPageRefs;
  origin: string;
  onSaved: (page: BusinessPageView, refs: BusinessPageRefs) => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** Pestaña visible: «page» (contenido) o «seo» (SEO). Ambas comparten el mismo borrador y el mismo «Guardar». */
  tab?: EditorTab;
  onTabChange?: (tab: EditorTab) => void;
}) {
  const [d, setD] = useState<Draft>(() => toDraft(page, refs.defaults, refs.brandName, serviceIdSet(refs)));
  const [initial, setInitial] = useState(() => JSON.stringify(toDraft(page, refs.defaults, refs.brandName, serviceIdSet(refs))));
  const df = refs.defaults;
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const dirty = JSON.stringify(d) !== initial;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD((cur) => ({ ...cur, [key]: value }));
  const toggleBlock = (b: PageBlock) => set("hidden", d.hidden.includes(b) ? d.hidden.filter((x) => x !== b) : [...d.hidden, b]);

  const eventById = useMemo(() => new Map(refs.events.map((e) => [e.id, e])), [refs.events]);
  const available = refs.events.filter((e) => !d.itemIds.includes(e.id));
  const mainId = effectivePrimary(d.cover.map((c) => c.id), d.primaryId);
  // Algún botón resulta «WhatsApp» pero el negocio no tiene un WhatsApp público válido: se avisa antes de publicar un enlace roto.
  const bookMissing = !refs.bookingReady && !d.hidden.includes("services") && refs.services.some((s) => resolveServiceAction(d.actionMode, s.action, d.itemActions[s.id]) === "book");
  const waMissing = !refs.whatsappReady && !d.hidden.includes("services") && refs.services.some((s) => resolveServiceAction(d.actionMode, s.action, d.itemActions[s.id]) === "whatsapp");
  const link = `${origin}${page.path.replace(page.slug, d.slug || page.slug)}`;

  async function save() {
    setError(null);
    const patch = toPatch(d, df, refs.brandName);
    const issue = pageFieldIssue(patch);
    if (issue) {
      setFieldErrors({ [issue.field]: issue.message });
      setError(issue.message);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const saved = await apiFetch<{ page: BusinessPageView; refs: BusinessPageRefs }>("/api/business-page", { method: "PUT", json: patch });
      const next = toDraft(saved.page, saved.refs.defaults, saved.refs.brandName, serviceIdSet(saved.refs));
      setD(next);
      setInitial(JSON.stringify(next));
      onSaved(saved.page, saved.refs);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  const textArea = (id: string, value: string, key: "about" | "policies", max: number, rows = 4) => (
    <Textarea id={id} rows={rows} maxLength={max} value={value} onChange={(e) => set(key, e.target.value)} />
  );

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {page.warnings.length > 0 && (
        <ul role="status" className="space-y-1 rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
          {[...new Set(page.warnings)].map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      <div role="tablist" aria-label="Secciones de la Página de negocio" className="flex gap-1 border-b">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`bp-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`bp-panel-${t.id}`}
            onClick={() => onTabChange?.(t.id)}
            className={cn(
              "-mb-px border-b-2 px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === t.id ? "border-primary text-foreground" : "border-transparent text-text-3 hover:text-foreground"
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Las dos pestañas se quedan montadas (solo se ocultan): cambiar de una a otra no pierde lo escrito. */}
      <div role="tabpanel" id="bp-panel-page" aria-labelledby="bp-tab-page" hidden={tab !== "page"} className="space-y-6">
      <Section title="Enlace y estado" d={d} onToggle={toggleBlock}>
        <div className="flex items-center justify-between gap-3 rounded-md border p-3">
          <div>
            <p className="text-sm font-semibold">{d.active ? "Activa: cualquiera con el enlace la ve" : "Pausada: nadie la ve todavía"}</p>
            <p className="text-xs text-text-3">Una página pausada responde «no disponible».</p>
          </div>
          <Switch checked={d.active} onCheckedChange={(v) => set("active", v)} label="Página activa" />
        </div>
        <Field label="Dirección de la página" htmlFor="bp-slug" error={fieldErrors.slug} hint="Solo letras, números y guiones. Cambiarla rompe los enlaces ya compartidos.">
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-sm text-text-3">/negocio/</span>
            <Input id="bp-slug" value={d.slug} maxLength={PAGE_LIMITS.slug.max} onChange={(e) => set("slug", e.target.value.toLowerCase())} />
          </div>
        </Field>
        {page.exists && !dirty && (
          <div className="flex flex-wrap gap-1.5">
            <CopyLink url={link} />
            <a href={page.path} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border-strong px-3 text-xs font-semibold hover:border-foreground">
              <ExternalLink className="h-3.5 w-3.5" aria-hidden /> Abrir
            </a>
          </div>
        )}
        <Field
          label="Nombre de la página"
          htmlFor="bp-name"
          hint={`Obligatorio. Es el título de tu página; si no lo completas, se usa el nombre de tu marca: «${refs.brandName}». Útil para distinguir una sede o una propuesta.`}
        >
          <Input
            id="bp-name"
            required
            value={d.pageName}
            maxLength={PAGE_LIMITS.pageName}
            placeholder={refs.brandName}
            onChange={(e) => set("pageName", e.target.value)}
            // Al salir sin completarlo vuelve el nombre de la marca.
            onBlur={() => d.pageName.trim() === "" && set("pageName", refs.brandName)}
          />
        </Field>
        <Field label="Frase corta bajo el nombre (opcional)" htmlFor="bp-tagline">
          <Input id="bp-tagline" value={d.tagline} maxLength={PAGE_LIMITS.tagline} onChange={(e) => set("tagline", e.target.value)} />
        </Field>
      </Section>

      <Section title="Galería" block="gallery" d={d} onToggle={toggleBlock}>
        {d.cover.length === 0 && <p className="text-xs text-text-3">Sin imágenes: la página no muestra galería.</p>}
        {/* El mismo componente que la galería de Servicios: numerada, con asa, ◀ ▶, ✕ y «Agregar». */}
        <SortableGallery
          id="bp-gallery"
          columnsClass="grid-cols-3 sm:grid-cols-4"
          items={d.cover.map((c, i) => ({
            id: c.id,
            name: `Imagen ${i + 1}`,
            src: c.url,
            badge: c.id === mainId ? { text: "★ Principal", className: "bg-primary text-primary-foreground" } : null,
          }))}
          free={PAGE_LIMITS.covers - d.cover.length}
          onAdd={() => setPicking(true)}
          // El nombre vive en la biblioteca: aquí las fotos se etiquetan «Imagen N», así que no hay nada local que actualizar.
          onRename={() => undefined}
          onReorder={(ids) => set("cover", ids.map((id) => d.cover.find((c) => c.id === id)!))}
          onRemove={(id) => set("cover", d.cover.filter((x) => x.id !== id))}
          extras={(item) => (
            <>
              {/* «Principal» solo marca: no mueve la imagen. */}
              <button
                type="button"
                className={galleryButtonClass}
                disabled={item.id === mainId}
                aria-pressed={item.id === mainId}
                aria-label={item.id === mainId ? `${item.name} es la principal` : `Marcar ${item.name} como principal`}
                title={item.id === mainId ? "Es la principal" : "Marcar como principal"}
                onClick={() => set("primaryId", item.id)}
              >
                <Star className={cn("h-3.5 w-3.5", item.id === mainId && "fill-current")} aria-hidden />
              </button>
            </>
          )}
        />
        <p className="text-xs text-text-3">
          Hasta {PAGE_LIMITS.covers}. Puedes elegir o subir varias a la vez. La marcada como «Principal» es la que se ve grande al abrir la página; marcarla (★) no cambia el orden de las demás.
        </p>
        {picking && (
          <GalleryPickerDialog
            soloImagenes
            excludeIds={d.cover.map((c) => c.id)}
            maxSelect={PAGE_LIMITS.covers - d.cover.length}
            onClose={() => setPicking(false)}
            onPick={(medios) => {
              setPicking(false);
              set("cover", [...d.cover, ...medios.filter((m) => !d.cover.some((c) => c.id === m.id)).map((m) => ({ id: m.id, url: m.ruta }))].slice(0, PAGE_LIMITS.covers));
            }}
          />
        )}
      </Section>

      <Section title="Servicios" block="services" d={d} onToggle={toggleBlock}>
        {refs.services.length === 0 ? (
          <p className="text-xs text-text-3">
            Aún no tienes servicios activos. Créalos en <a href="/servicios" className="underline underline-offset-2">Servicios</a> y aparecerán aquí solos.
          </p>
        ) : (
          <>
            <div className="space-y-1.5">
              <p className="text-[13px] font-medium">Botón de los servicios</p>
              <Pills label="Regla general de los botones" value={d.actionMode} options={MODE_OPTIONS} onChange={(v) => set("actionMode", v)} />
            </div>
            {bookMissing && (
              <p role="alert" className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
                «Agendar» aún no tiene a dónde llevar: crea un <a href="/recursos" className="font-semibold underline underline-offset-2">evento</a> o completa el celular de tu{" "}
                <a href="/ajustes/negocio/perfil" className="font-semibold underline underline-offset-2">Perfil</a>.
              </p>
            )}
            {waMissing && (
              <p role="alert" className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
                Falta configurar tu número de WhatsApp: los botones «WhatsApp» no tendrán a dónde llevar y no se mostrarán.{" "}
                <a href="/ajustes/negocio/perfil" className="font-semibold underline underline-offset-2">Configurarlo en tu Perfil</a>
              </p>
            )}
            <ul className="divide-y rounded-md border" aria-label="Servicios que muestra la página">
              {refs.services.map((s) => {
                const effective = resolveServiceAction(d.actionMode, s.action, d.itemActions[s.id]);
                const own = d.itemActions[s.id] ?? "service";
                return (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="min-w-0 text-sm">
                      <span className="font-medium">{s.name}</span>
                      <span className="text-xs text-text-3"> · {effective === "whatsapp" ? "WhatsApp" : "Agendar"}</span>
                    </span>
                    {d.actionMode === "per_service" && (
                      <Pills
                        size="sm"
                        label={`Botón de ${s.name}`}
                        value={own}
                        options={[
                          { id: "service", label: "Usar ajuste del servicio" },
                          { id: "book", label: "Agendar" },
                          { id: "whatsapp", label: "WhatsApp" },
                        ]}
                        onChange={(v) => {
                          const next = { ...d.itemActions };
                          if (v === "service") delete next[s.id];
                          else next[s.id] = v;
                          set("itemActions", next);
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-text-3">
              Se muestran todos tus servicios activos del catálogo, con su duración y precio. Cada uno lleva un solo botón: «Agendar» (a su reserva) o «WhatsApp» (con el nombre del servicio ya escrito). Su ajuste propio se elige en{" "}
              <a href="/servicios" className="underline underline-offset-2">Servicios</a>.
            </p>
          </>
        )}
      </Section>

      <Section title="Eventos reservables" block="events" d={d} onToggle={toggleBlock}>
        {d.itemIds.length === 0 && <p className="text-xs text-text-3">Sin elegir ninguno, la página ofrece todos tus eventos activos. Elige algunos para mostrar solo esos y en tu orden.</p>}
        <ol className="space-y-1.5">
          {d.itemIds.map((id, i) => {
            const e = eventById.get(id);
            return (
              <li key={id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                <span className="min-w-0 text-sm">
                  <span className="font-semibold">{e?.name ?? "Evento que ya no existe"}</span>
                  {e && <span className="text-xs text-text-3"> · {e.durationMinutes} min{e.status !== "active" ? " · en pausa" : ""}</span>}
                </span>
                <span className="flex shrink-0">
                  <Button type="button" size="sm" variant="ghost" aria-label="Subir" disabled={i === 0} onClick={() => set("itemIds", move(d.itemIds, i, -1))}>
                    <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <Button type="button" size="sm" variant="ghost" aria-label="Bajar" disabled={i === d.itemIds.length - 1} onClick={() => set("itemIds", move(d.itemIds, i, 1))}>
                    <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <Button type="button" size="sm" variant="ghost" aria-label="Quitar" onClick={() => set("itemIds", d.itemIds.filter((x) => x !== id))}>
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </span>
              </li>
            );
          })}
        </ol>
        {available.length > 0 ? (
          <div>
            <p className="mb-1.5 text-xs text-text-3">Agregar a la página:</p>
            <div className="flex flex-wrap gap-2">
              {available.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => set("itemIds", [...d.itemIds, e.id])}
                  className={cn("min-h-8 rounded-full border border-border-strong px-3 text-[13px] hover:border-foreground", e.status !== "active" && "opacity-60")}
                >
                  + {e.name}
                </button>
              ))}
            </div>
          </div>
        ) : (
          refs.events.length === 0 && <p className="text-xs text-text-3">Primero crea un evento: aparece aquí para elegirlo.</p>
        )}
        <p className="text-xs text-text-3">Cada uno lleva a su página de reserva. Los pausados no se muestran al público.</p>
      </Section>

      <Section title="Ubicación" block="location" d={d} onToggle={toggleBlock}>
        <ProfileValue label="Dirección o referencia" value={df.address} />
        <ProfileValue label="Enlace del mapa" value={df.mapUrl} empty="Sin enlace: el botón «Ver en el mapa» busca la dirección en Google Maps." />
        <ProfileLink />
      </Section>

      <Section title="Sobre nosotros" block="about" d={d} onToggle={toggleBlock}>
        <p className="text-xs text-text-3">
          Se completa con la descripción de tu <a href="/ajustes/negocio/perfil" className="underline underline-offset-2">Perfil</a>. Si lo cambias aquí, solo cambia en esta página.
        </p>
        {textArea("bp-about", d.about, "about", PAGE_LIMITS.about)}
        <SourceNote value={d.about} source={df.about} onReset={() => set("about", df.about)} />
      </Section>

      <Section title="Equipo" block="team" d={d} onToggle={toggleBlock}>
        {refs.staff.length === 0 ? (
          <p className="text-xs text-text-3">No hay profesionales activos. Agrégalos en Equipo y elige aquí cuáles se ven.</p>
        ) : (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Quién se ve en la página">
            {refs.staff.map((s) => {
              const on = d.staffIds.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set("staffIds", on ? d.staffIds.filter((x) => x !== s.id) : [...d.staffIds, s.id])}
                  className={cn("min-h-8 rounded-full border px-3 text-[13px] transition-colors", on ? "border-primary bg-primary text-primary-foreground" : "border-border-strong hover:border-foreground")}
                >
                  {s.name}
                </button>
              );
            })}
          </div>
        )}
        <p className="text-xs text-text-3">Solo se muestra el nombre y la foto. Sin nadie elegido se entiende que todo tu equipo activo que recibe citas da el servicio, y se muestra completo mientras el bloque esté visible.</p>
      </Section>

      <Section title="Horarios de apertura" block="hours" d={d} onToggle={toggleBlock}>
        <p className="text-xs text-text-3">Se toman del horario de tu agenda (Ajustes → Agenda) y se muestran en formato de 12 horas. No hay nada que escribir aquí.</p>
      </Section>

      <Section title="Contacto" block="contact" d={d} onToggle={toggleBlock}>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
          <ProfileValue label="Celular público" value={df.phone} />
          <ProfileValue label="Correo de contacto" value={df.email} />
        </div>
        <p className="text-xs text-text-3">Si tu Perfil indica que el celular tiene WhatsApp, la página también ofrece «Escribir por WhatsApp» con ese mismo número.</p>
        <ProfileLink />
      </Section>

      <Section title="Redes sociales" d={d} onToggle={toggleBlock}>
        <p className="text-xs text-text-3">
          Salen las que tienes activas en tu <a href="/ajustes/negocio/perfil" className="underline underline-offset-2">Perfil</a>. Si agregas, cambias o quitas una aquí, también se actualiza en tu Perfil. Se muestran junto con el bloque «Contacto».
        </p>
        <SocialLinksEditor value={d.socials} onChange={(next) => set("socials", Object.fromEntries(SOCIAL_IDS.map((k) => [k, next[k] ?? ""])) as Record<SocialKey, string>)} />
        {Object.entries(fieldErrors).filter(([k]) => k.startsWith("socials")).map(([k, m]) => (
          <p key={k} role="alert" className="text-xs text-danger-text">{m}</p>
        ))}
      </Section>

      <Section title="Información adicional y políticas" block="policies" d={d} onToggle={toggleBlock}>
        {textArea("bp-policies", d.policies, "policies", PAGE_LIMITS.policies)}
        <p className="text-xs text-text-3">Por ejemplo: cancelación, reservas y formas de pago.</p>
      </Section>

      <Section title="Comodidades del local" block="amenities" d={d} onToggle={toggleBlock}>
        <ChecklistEditor id="bp-amen" options={AMENITY_OPTIONS} value={d.amenities} onChange={(v) => set("amenities", v)} placeholder="Otra comodidad…" />
      </Section>

      <Section title="Normas de salud y seguridad" block="health" d={d} onToggle={toggleBlock}>
        <ChecklistEditor id="bp-health" options={HEALTH_OPTIONS} value={d.health} onChange={(v) => set("health", v)} placeholder="Otra norma…" />
      </Section>

      <Section title="Reseñas" block="reviews" d={d} onToggle={toggleBlock}>
        <p className="text-xs text-text-3">
          Se muestran solo reseñas reales de tus clientes. Todavía no hay reseñas conectadas en Lía, así que este bloque no aparece en la página; nunca se inventan puntuaciones.
        </p>
      </Section>

      </div>

      <div role="tabpanel" id="bp-panel-seo" aria-labelledby="bp-tab-seo" hidden={tab !== "seo"}>
        <BusinessPageSeoTab d={d.seo} onChange={(patch) => set("seo", { ...d.seo, ...patch })} base={refs.seoBase} pageUrl={link} active={d.active} />
      </div>

      <ModalFooter error={error}>
        <Button type="submit" disabled={busy || !dirty}>
          {busy ? "Guardando…" : page.exists ? "Guardar cambios" : "Crear página"}
        </Button>
      </ModalFooter>
    </form>
  );
}
