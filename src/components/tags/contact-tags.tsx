"use client";

import { useEffect, useState } from "react";
import { apiFetch, describeError } from "@/components/negocio/api";
import { TagPicker } from "@/components/tags/tag-picker";
import type { TagDto } from "@/lib/tags";

/**
 * La sección «Etiquetas» de una ficha que no es la Bandeja (Clientes, Contactos): carga las del contacto y las
 * muestra con el mismo selector de siempre. No depende de que exista una conversación. Con `readOnly` solo se ven.
 * Los cambios se guardan al instante, sin esperar al «Guardar» del formulario que la contenga.
 */
export function ContactTags({ contactId, readOnly }: { contactId: string; readOnly?: boolean }) {
  const [tags, setTags] = useState<TagDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setTags(null);
    setError(null);
    apiFetch<{ tags: TagDto[] }>(`/api/contacts/${contactId}/tags`)
      .then((r) => alive && setTags(r.tags))
      .catch((e) => alive && setError(describeError(e)));
    return () => {
      alive = false;
    };
  }, [contactId]);

  return (
    <section aria-label="Etiquetas">
      <h3 className="mb-1.5 text-xs font-semibold text-text-2">Etiquetas</h3>
      {error ? (
        <p role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : tags === null ? (
        <div className="h-6 w-40 animate-pulse rounded-full bg-subtle" aria-busy aria-label="Cargando etiquetas" />
      ) : (
        <TagPicker contactId={contactId} tags={tags} onChange={setTags} readOnly={readOnly} />
      )}
    </section>
  );
}
