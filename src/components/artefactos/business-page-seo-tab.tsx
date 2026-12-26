"use client";

import { useState } from "react";
import { Globe, ImagePlus, Link2, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GalleryPickerDialog, type ImagenElegida } from "@/components/medios/media-picker";
import { Field } from "@/components/negocio/fields";
import { apiFetch, describeError } from "@/components/negocio/api";
import { dedupeKeywords, lengthTone, resolveSeo, SEO_LIMITS, type LengthTone, type SeoBase } from "@/lib/business-page-seo";
import type { SeoSuggestResult, SeoSuggestion } from "@/server/business-page/seo-ai";
import { cn } from "@/lib/utils";

/** Lo que el editor guarda de SEO y compartir (texto en blanco = «usar el de la página»). */
export type SeoDraft = {
  title: string;
  description: string;
  summary: string;
  keywords: string[];
  image: ImagenElegida | null;
};

const TONE_TEXT: Record<LengthTone, string> = {
  empty: "Vacío: se usará el de tu página",
  short: "Corto: aprovecha más espacio",
  good: "Buena longitud",
  long: "Largo: Google puede cortarlo",
};
const TONE_CLASS: Record<LengthTone, string> = { empty: "text-text-3", short: "text-warning-text", good: "text-success-text", long: "text-warning-text" };

function Counter({ length, max, min, goodMax }: { length: number; max: number; min: number; goodMax: number }) {
  const tone = lengthTone(length, min, goodMax);
  return (
    <p className={cn("text-xs", TONE_CLASS[tone])}>
      {length}/{max} · {TONE_TEXT[tone]}
    </p>
  );
}

const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** Vista previa de cómo se ve el enlace al compartirlo (WhatsApp, redes) y en un resultado de Google. */
function Previews({ title, description, image, url, siteName }: { title: string; description: string | null; image: string | null; url: string; siteName: string }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div>
        <p className="mb-1.5 text-xs font-semibold text-text-2">Al compartir el enlace (WhatsApp, redes, chats)</p>
        <div className="overflow-hidden rounded-xl border bg-card">
          {image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt="Imagen que se verá al compartir" className="aspect-[1.91/1] w-full object-cover" />
          ) : (
            <div className="flex aspect-[1.91/1] w-full items-center justify-center bg-secondary text-xs text-text-3">Sin imagen: se compartirá sin vista previa visual</div>
          )}
          <div className="space-y-0.5 border-t p-3">
            <p className="truncate text-[11px] uppercase tracking-wide text-text-3">{host(url)}</p>
            <p className="line-clamp-2 break-words text-sm font-semibold">{title}</p>
            {description && <p className="line-clamp-2 break-words text-xs text-text-3">{description}</p>}
          </div>
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-xs font-semibold text-text-2">En Google</p>
        <div className="rounded-xl border bg-card p-3">
          <p className="flex items-center gap-1.5 truncate text-xs text-text-2">
            <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden /> {siteName} <span className="truncate text-text-3">· {host(url)}</span>
          </p>
          <p className="mt-1 line-clamp-2 break-words text-[17px] leading-snug text-[#1a0dab] dark:text-[#8ab4f8]">{title}</p>
          {description ? <p className="mt-0.5 line-clamp-3 break-words text-[13px] text-text-2">{description}</p> : <p className="mt-0.5 text-xs text-text-3">Sin descripción: Google elegirá un fragmento de tu página.</p>}
        </div>
      </div>
    </div>
  );
}

function KeywordsEditor({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const next = dedupeKeywords([...value, ...draft.split(",")]);
    if (next.length !== value.length || draft.trim()) onChange(next);
    setDraft("");
  };
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Palabras clave">
          {value.map((k) => (
            <li key={k} className="inline-flex items-center gap-1 rounded-full border border-border-strong py-0.5 pl-3 pr-1 text-[13px]">
              {k}
              <button type="button" aria-label={`Quitar ${k}`} className="rounded-full p-1 hover:bg-secondary" onClick={() => onChange(value.filter((x) => x !== k))}>
                <X className="h-3 w-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input
          aria-label="Nueva palabra clave"
          value={draft}
          maxLength={SEO_LIMITS.keywordLength * 2}
          placeholder="Por ejemplo: barbería en Miraflores"
          disabled={value.length >= SEO_LIMITS.keywords}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="outline" onClick={add} disabled={!draft.trim() || value.length >= SEO_LIMITS.keywords}>
          Agregar
        </Button>
      </div>
    </div>
  );
}

export function BusinessPageSeoTab({
  d,
  onChange,
  base,
  pageUrl,
  active,
}: {
  d: SeoDraft;
  onChange: (patch: Partial<SeoDraft>) => void;
  base: SeoBase;
  /** Enlace público completo (con la dirección que está escrita en el editor). */
  pageUrl: string;
  active: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const [ai, setAi] = useState<{ busy: boolean; error: string | null; suggestion: SeoSuggestion | null }>({ busy: false, error: null, suggestion: null });

  const resolved = resolveSeo(
    { title: d.title.trim() || null, description: d.description.trim() || null, summary: d.summary.trim() || null, keywords: d.keywords, imageMediaId: d.image?.id ?? null },
    base,
    d.image?.url ?? null
  );

  async function suggest() {
    setAi({ busy: true, error: null, suggestion: null });
    try {
      const res = await apiFetch<SeoSuggestResult>("/api/business-page/seo-suggest", { method: "POST", json: {} });
      if (res.ok) setAi({ busy: false, error: null, suggestion: res.suggestion });
      else setAi({ busy: false, error: res.message, suggestion: null });
    } catch (err) {
      setAi({ busy: false, error: describeError(err), suggestion: null });
    }
  }

  function applySuggestion(s: SeoSuggestion) {
    onChange({ title: s.title, description: s.description, summary: s.summary, keywords: s.keywords });
    setAi({ busy: false, error: null, suggestion: null });
  }

  return (
    <div className="space-y-6">
      {!active && (
        <p role="status" className="rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
          Tu página está en pausa: nadie puede abrir el enlace ni verá esta vista previa hasta que la actives (pestaña «Página»).
        </p>
      )}

      <fieldset className="space-y-3">
        <legend className="text-[13px] font-bold uppercase tracking-wide text-text-3">Vista previa</legend>
        <Previews title={resolved.title} description={resolved.description} image={resolved.image} url={pageUrl} siteName={base.name} />
        <p className="flex items-center gap-1.5 text-xs text-text-3">
          <Link2 className="h-3.5 w-3.5" aria-hidden /> Lo que dejes vacío se completa con lo que ya tiene tu página; nunca se inventan datos.
        </p>
      </fieldset>

      <fieldset className="space-y-3 border-t pt-4">
        <legend className="text-[13px] font-bold uppercase tracking-wide text-text-3">Asistente con IA (opcional)</legend>
        <p className="text-xs text-text-3">
          Propone un título, una descripción, un resumen y palabras clave usando solo los datos reales de tu negocio. Nada se guarda hasta que lo revises y pulses «Guardar cambios».
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void suggest()} disabled={ai.busy}>
          <Sparkles className="h-4 w-4" aria-hidden /> {ai.busy ? "Generando…" : "Generar / mejorar sugerencia con IA"}
        </Button>
        {ai.error && (
          <p role="status" className="rounded-md border border-border-strong bg-subtle px-3 py-2 text-xs text-text-2">
            {ai.error}
          </p>
        )}
        {ai.suggestion && (
          <div className="space-y-2 rounded-lg border border-primary/40 bg-secondary/40 p-3 text-sm" aria-label="Sugerencia de la IA">
            <p className="text-xs font-semibold text-text-2">Borrador de la IA (revísalo antes de usarlo)</p>
            <dl className="space-y-1.5">
              <div>
                <dt className="text-xs text-text-3">Título</dt>
                <dd className="break-words font-semibold">{ai.suggestion.title}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-3">Descripción</dt>
                <dd className="break-words">{ai.suggestion.description}</dd>
              </div>
              <div>
                <dt className="text-xs text-text-3">Resumen para buscadores e IA</dt>
                <dd className="break-words">{ai.suggestion.summary}</dd>
              </div>
              {ai.suggestion.keywords.length > 0 && (
                <div>
                  <dt className="text-xs text-text-3">Palabras clave</dt>
                  <dd>{ai.suggestion.keywords.join(", ")}</dd>
                </div>
              )}
            </dl>
            <div className="flex gap-2 pt-1">
              <Button type="button" size="sm" onClick={() => applySuggestion(ai.suggestion!)}>
                Usar en los campos
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setAi({ busy: false, error: null, suggestion: null })}>
                Descartar
              </Button>
            </div>
          </div>
        )}
      </fieldset>

      <fieldset className="space-y-4 border-t pt-4">
        <legend className="text-[13px] font-bold uppercase tracking-wide text-text-3">Título y descripción</legend>
        <Field label="Título (meta title)" htmlFor="seo-title" hint={`Es lo primero que se lee en Google y al compartir. Si lo dejas vacío: «${resolved.title}».`}>
          <Input id="seo-title" value={d.title} maxLength={SEO_LIMITS.title} placeholder={resolved.title} onChange={(e) => onChange({ title: e.target.value })} />
          <Counter length={d.title.trim().length} max={SEO_LIMITS.title} min={30} goodMax={60} />
        </Field>
        <Field label="Descripción (meta description)" htmlFor="seo-desc" hint="Una o dos frases que expliquen qué ofreces y dónde. Si la dejas vacía se usa tu resumen o la descripción de tu página.">
          <Textarea id="seo-desc" rows={3} value={d.description} maxLength={SEO_LIMITS.description} placeholder={resolved.description ?? ""} onChange={(e) => onChange({ description: e.target.value })} />
          <Counter length={d.description.trim().length} max={SEO_LIMITS.description} min={70} goodMax={160} />
        </Field>
      </fieldset>

      <fieldset className="space-y-3 border-t pt-4">
        <legend className="text-[13px] font-bold uppercase tracking-wide text-text-3">Imagen para compartir</legend>
        {d.image ? (
          <div className="flex items-start gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={d.image.url} alt="Imagen elegida para compartir" className="aspect-[1.91/1] w-48 rounded-md border object-cover" />
            <div className="flex flex-col gap-1.5">
              <Button type="button" size="sm" variant="outline" onClick={() => setPicking(true)}>
                Cambiar
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => onChange({ image: null })}>
                <X className="h-3.5 w-3.5" aria-hidden /> Quitar
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setPicking(true)}>
              <ImagePlus className="h-4 w-4" aria-hidden /> Elegir de Medios
            </Button>
            <p className="text-xs text-text-3">
              {base.image ? "Sin elegir una, se usa la imagen principal de tu galería (o tu logo)." : "Sin imagen elegida y sin galería ni logo, el enlace se comparte sin imagen."}
            </p>
          </div>
        )}
        <p className="text-xs text-text-3">Recomendado: horizontal, de 1200 × 630 px. Debe ser una imagen de tu biblioteca de Medios.</p>
        {picking && (
          <GalleryPickerDialog
            soloImagenes
            excludeIds={d.image ? [d.image.id] : []}
            maxSelect={1}
            onClose={() => setPicking(false)}
            onPick={(medios) => {
              setPicking(false);
              const m = medios[0];
              if (m) onChange({ image: { id: m.id, url: m.ruta } });
            }}
          />
        )}
      </fieldset>

      <fieldset className="space-y-4 border-t pt-4">
        <legend className="text-[13px] font-bold uppercase tracking-wide text-text-3">Buscadores e inteligencia artificial</legend>
        <Field label="Enfoque: palabras clave" htmlFor="seo-kw" hint={`Hasta ${SEO_LIMITS.keywords}. Frases con las que tu cliente te buscaría (servicio + zona). Se publican como metadatos y datos estructurados.`}>
          <KeywordsEditor value={d.keywords} onChange={(keywords) => onChange({ keywords })} />
        </Field>
        <Field
          label="Resumen para buscadores y asistentes de IA"
          htmlFor="seo-summary"
          hint="2 a 4 frases factuales: qué es tu negocio, qué ofrece y dónde. Los asistentes de IA y Google lo leen como datos estructurados (schema.org), no se muestra en la página."
        >
          <Textarea id="seo-summary" rows={4} value={d.summary} maxLength={SEO_LIMITS.summary} onChange={(e) => onChange({ summary: e.target.value })} />
          <p className="text-xs text-text-3">
            {d.summary.length}/{SEO_LIMITS.summary}
          </p>
        </Field>
        <p className="text-xs text-text-3">
          Además, tu página publica sola: nombre, dirección y teléfono (si los muestras), redes y la lista de servicios, siempre con tus datos reales. Sin reseñas reales no se publica ninguna calificación.
        </p>
      </fieldset>
    </div>
  );
}
