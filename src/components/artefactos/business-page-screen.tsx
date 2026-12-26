"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiFetch, describeError } from "@/components/negocio/api";
import { CopyLink } from "@/components/citas/event-types-client";
import { BusinessPageEditor, type EditorTab } from "@/components/artefactos/business-page-editor";
import { ConfirmBar } from "@/components/artefactos/artifacts-client";
import { ARTIFACT_KINDS } from "@/lib/artifacts";
import type { BusinessPageRefs, BusinessPageView } from "@/server/business-page/page";

const BACK_HREF = "/artefactos";

/**
 * La Página de negocio como pantalla propia dentro de Artefactos (antes era un panel lateral angosto): encabezado con
 * regreso al listado, enlace público y dos pestañas — «Página» (contenido) y «SEO». La pestaña vive en la URL
 * (`?tab=seo`) y, con cambios sin guardar, salir (regresar, cerrar o recargar) pregunta antes.
 */
export function BusinessPageScreen({ initialTab }: { initialTab: EditorTab }) {
  const [data, setData] = useState<{ page: BusinessPageView; refs: BusinessPageRefs } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Sube al guardar: el editor se vuelve a montar con lo guardado.
  const [version, setVersion] = useState(0);
  const [tab, setTab] = useState<EditorTab>(initialTab);
  const [dirty, setDirty] = useState(false);
  const [origin, setOrigin] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const dirtyRef = useRef(false);

  useEffect(() => setOrigin(window.location.origin), []);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<{ page: BusinessPageView; refs: BusinessPageRefs }>("/api/business-page"));
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const onDirtyChange = useCallback((d: boolean) => {
    dirtyRef.current = d;
    setDirty(d);
  }, []);

  // Cerrar la pestaña o recargar con cambios sin guardar: el navegador avisa.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  function changeTab(next: EditorTab) {
    setTab(next);
    const qs = new URLSearchParams(window.location.search);
    if (next === "page") qs.delete("tab");
    else qs.set("tab", next);
    const s = qs.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${s ? `?${s}` : ""}`);
  }

  function goBack(e: React.MouseEvent) {
    if (dirtyRef.current && !window.confirm("Tienes cambios sin guardar. ¿Descartarlos y volver a Artefactos?")) e.preventDefault();
  }

  async function remove() {
    setDeleting(true);
    try {
      await apiFetch("/api/business-page", { method: "DELETE" });
      dirtyRef.current = false;
      setDirty(false);
      window.location.assign(BACK_HREF);
    } catch (err) {
      setError(describeError(err));
      setDeleting(false);
    }
  }

  const page = data?.page;
  const url = page ? `${origin}${page.path}` : "";

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <a href={BACK_HREF} onClick={goBack} className="inline-flex items-center gap-1 text-sm font-semibold text-text-2 hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Volver a Artefactos
      </a>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-xl">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold">{ARTIFACT_KINDS.page.label}</h3>
            {page && <Badge variant={page.exists && page.status === "active" ? "default" : "secondary"}>{!page.exists ? "Sin crear" : page.status === "active" ? "Activa" : "En pausa"}</Badge>}
            {dirty && <span className="text-xs font-semibold text-warning-text">Cambios sin guardar</span>}
          </div>
          <p className="mt-1 text-sm text-text-3">Tu escaparate público: se arma con lo que ya tienes en Lía y solo muestra los bloques con datos.</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {page?.exists && !dirty && (
            <>
              <CopyLink url={url} />
              <a href={page.path} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border-strong px-3 text-xs font-semibold hover:border-foreground">
                <ExternalLink className="h-3.5 w-3.5" aria-hidden /> Abrir
              </a>
            </>
          )}
          {page?.exists && (
            <Button size="sm" variant="outline" aria-label="Borrar la Página de negocio" disabled={deleting} onClick={() => setConfirmDelete(true)}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden /> Borrar
            </Button>
          )}
        </div>
      </div>

      {confirmDelete && (
        <ConfirmBar question="¿Borrar la Página de negocio? Su enlace dejará de funcionar y se pierde su configuración (incluido el SEO)." busy={deleting} onConfirm={() => void remove()} onCancel={() => setConfirmDelete(false)} />
      )}

      {error && (
        <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-md border border-success-soft bg-success-tint px-3 py-2 text-sm text-success-text">
          {notice}
        </p>
      )}

      {!data && !error && <p className="text-sm text-text-3">Cargando…</p>}
      {data && origin !== "" && (
        <div className="rounded-xl border bg-card p-4 sm:p-6">
          <BusinessPageEditor
            // Al guardar se vuelve a montar con lo guardado (y deja de verse «con cambios»), conservando la pestaña.
            key={`page-${version}`}
            page={data.page}
            refs={data.refs}
            origin={origin}
            tab={tab}
            onTabChange={changeTab}
            onDirtyChange={onDirtyChange}
            onSaved={(p, r) => {
              setData({ page: p, refs: r });
              setVersion((v) => v + 1);
              dirtyRef.current = false;
              setNotice(`Guardado (${new Date().toLocaleTimeString("es-PE", { hour: "numeric", minute: "2-digit", hour12: true })}).`);
            }}
          />
        </div>
      )}
    </div>
  );
}
