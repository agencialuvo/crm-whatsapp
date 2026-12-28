"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  BotOff,
  MessageSquareText,
  Search,
  Send,
  Upload,
  UserPlus,
  Users,
} from "lucide-react";
import type { ContactDto } from "@/lib/types";
import { formatPhone } from "@/lib/utils";
import { ContactAvatar } from "@/components/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTablePagination, DataTableToolbar } from "@/components/ui/data-table-pagination";
import { useDataTable } from "@/components/ui/use-data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SOURCE_LABELS } from "@/server/contact-source";
import { priorityRank } from "@/server/leads/priority";
import { PriorityBadge } from "@/components/pipeline/priority-picker";
import { CONSENT_LABELS, CONSENT_SOURCES, consentSummary, type ConsentSource } from "@/lib/contact-consent";
import { ImportContactsDialog } from "./import-contacts-dialog";
import { NewContactDialog } from "./new-contact-dialog";
import { StartConversation } from "./start-conversation";
import { DialogCloseButton } from "@/components/ui/dialog-close";
import { FilterSelect } from "@/components/ui/filter-select";
import { ContactTags } from "@/components/tags/contact-tags";
import { HeaderTools } from "@/components/header-tools";
import { PAGE_CONTAINER } from "@/lib/page-container";

export function ContactsClient({ canConfigure = false }: { canConfigure?: boolean } = {}) {
  const router = useRouter();
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState("all");
  const [stages, setStages] = useState<string[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<ContactDto | null>(null);
  const [creando, setCreando] = useState(false);
  const [importando, setImportando] = useState(false);
  const [escribiendo, setEscribiendo] = useState<ContactDto | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const table = useDataTable(contacts, { view: "contactos", resetKey: `${query}|${stage}|${showArchived}` });

  // Mismo rescate que en la Bandeja: lo tecleado antes de que hidrate el JS
  // se perdía en silencio. Ver conversation-list.tsx.
  useEffect(() => {
    const typed = inputRef.current?.value ?? "";
    if (typed) setQuery(typed);
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await fetch("/api/pipeline/stages").catch(() => null);
      if (!res?.ok) return;
      const data = (await res.json()) as { stages: { name: string }[] };
      setStages(data.stages.map((s) => s.name));
    })();
  }, []);

  const refetch = useCallback(async () => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (stage !== "all") params.set("stage", stage);
    if (showArchived) params.set("archived", "true");
    const res = await fetch(`/api/contacts?${params}`).catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { contacts: ContactDto[] };
    // A quién llamar primero: alta arriba, sin prioridad al final. El orden lo
    // decide esta lista, no el servidor, porque es una preferencia de trabajo y
    // no un dato del contacto.
    setContacts(
      [...data.contacts].sort(
        (a, b) => priorityRank(a.priority ?? null) - priorityRank(b.priority ?? null)
      )
    );
  }, [query, stage, showArchived]);

  useEffect(() => {
    const t = setTimeout(() => void refetch(), 250);
    return () => clearTimeout(t);
  }, [refetch]);

  /** Devuelve el mensaje de error (o `null` si salió bien) para que el diálogo que lo pidió lo enseñe. */
  async function patch(id: string, body: Record<string, unknown>): Promise<string | null> {
    const res = await fetch(`/api/contacts/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    void refetch();
    if (res?.ok) return null;
    const data = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
    return data?.error?.message ?? "No se pudo guardar. Revisa tu conexión.";
  }

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:gap-4 sm:px-6 sm:py-4">
        <div className="order-1 flex flex-wrap items-center gap-2">
          <h2 className="text-[17px] font-bold tracking-tight">Contactos</h2>
          <Button size="sm" onClick={() => setCreando(true)}>
            <UserPlus className="mr-1.5 h-4 w-4" strokeWidth={1.8} />
            Nuevo contacto
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setImportando(true)}>
            <Upload className="mr-1.5 h-4 w-4" strokeWidth={1.8} />
            Importar
          </Button>
        </div>
        <div className="order-3 flex w-full flex-wrap items-center gap-2 sm:order-2 sm:w-auto sm:gap-3">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="accent-primary"
            />
            Ver archivados
          </label>
          {stages.length > 0 && (
            <FilterSelect
              value={stage}
              defaultValue="all"
              onChange={setStage}
              ariaLabel="Filtrar por etapa del embudo"
              options={stages.map((s) => ({ value: s, label: s }))}
              labelPrefix="Etapa"
              placeholder="Todas"
              searchPlaceholder="Buscar etapa…"
              className="w-44"
            />
          )}
          <div className="relative w-full sm:w-auto">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              ref={inputRef}
              placeholder="Buscar por nombre o teléfono…"
              aria-label="Buscar contacto"
              defaultValue=""
              onChange={(e) => setQuery(e.target.value)}
              className="w-full pl-8 sm:w-72"
            />
          </div>
        </div>
        <div className="order-2 ml-auto sm:order-3 sm:ml-0">
          <HeaderTools />
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        {/* Mismo ancho y centrado que el resto de pantallas (ver `PAGE_CONTAINER`). `h-full`: el estado vacío
            sigue centrado en el alto disponible. */}
        <div className={`${PAGE_CONTAINER} h-full`}>
          {contacts.length === 0 ? (
            query.trim() || stage !== "all" ? (
              <EmptyState
                icon={Search}
                className="h-full"
                title="Sin resultados"
                description={
                  <>
                    Nadie coincide con
                    {query.trim() ? ` «${query.trim()}»` : ""}
                    {query.trim() && stage !== "all" ? " en" : ""}
                    {stage !== "all" ? ` la etapa «${stage}»` : ""}.
                  </>
                }
              />
            ) : (
              <EmptyState
                icon={Users}
                className="h-full"
                title="Sin contactos"
                description="Cada persona que escriba a tu WhatsApp quedará registrada aquí automáticamente."
              />
            )
          ) : (
            <>
            <DataTableToolbar {...table.pagination} noun={{ one: "contacto", other: "contactos" }} />
            <ul className="space-y-2">
              {table.rows.map((c) => (
                <li
                  key={c.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-3 sm:flex-nowrap sm:gap-x-4 sm:px-4"
                >
                  <ContactAvatar name={c.name} seed={c.id} />
                  {/* El 60% mínimo es lo que empuja los botones a su propio
                      renglón en el teléfono en vez de exprimir el nombre. */}
                  <div className="min-w-[60%] flex-1 sm:min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium">
                        {c.name}
                      </span>
                      {c.priority && <PriorityBadge value={c.priority} />}
                      {c.stageName && (
                        <Badge variant="outline">{c.stageName}</Badge>
                      )}
                      {c.archivedAt && (
                        <Badge variant="secondary">Archivado</Badge>
                      )}
                      {c.optedOut && (
                        <Badge
                          variant="warning"
                          title="Pidió no recibir mensajes automáticos: las automatizaciones no le envían"
                        >
                          Dado de baja
                        </Badge>
                      )}
                      {c.aiPaused && (
                        <Badge
                          variant="warning"
                          title="El agente no le responde a este contacto: lo atiendes tú"
                        >
                          <BotOff className="mr-1 h-3 w-3" strokeWidth={1.8} />
                          Sin agente
                        </Badge>
                      )}
                      {/* Solo la fuente que alguien capturó: presentar una
                          deducción como dato la volvería un número inventado en
                          cuanto se cuente por fuente. */}
                      {c.source?.source === "capturada" && (
                        <Badge variant="secondary">
                          {SOURCE_LABELS[c.source.value]}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {formatPhone(c.phone)}
                      {c.notes ? ` · ${c.notes.slice(0, 60)}` : ""}
                    </p>
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditing(c)}
                    >
                      Editar
                    </Button>
                    {/* A quien nunca escribió hay que abrirle la conversación con
                        una plantilla: es regla de Meta, no del CRM. */}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Escribir primero"
                      title="Escribir primero (con plantilla)"
                      onClick={() => setEscribiendo(c)}
                    >
                      <Send className="h-4 w-4" />
                    </Button>
                    <Link href={`/bandeja?contact=${c.id}`}>
                      <Button variant="ghost" size="icon" aria-label="Abrir conversación">
                        <MessageSquareText className="h-4 w-4" />
                      </Button>
                    </Link>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={c.archivedAt ? "Desarchivar" : "Archivar"}
                      onClick={() => void patch(c.id, { archived: !c.archivedAt })}
                    >
                      {c.archivedAt ? (
                        <ArchiveRestore className="h-4 w-4" />
                      ) : (
                        <Archive className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            </>
          )}
          {contacts.length > 0 && (
            <DataTablePagination
              {...table.pagination}
              noun={{ one: "contacto", other: "contactos" }}
              label="Paginación de contactos"
            />
          )}
        </div>
      </div>

      {editing && (
        <EditDialog
          contact={editing}
          canConfigure={canConfigure}
          onClose={() => setEditing(null)}
          onSave={async (patchBody) => {
            const error = await patch(editing.id, patchBody);
            if (!error) setEditing(null);
            return error;
          }}
        />
      )}

      {escribiendo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Escribir primero"
          onClick={() => setEscribiendo(null)}
        >
          <div
            className="relative w-full max-w-md rounded-lg border bg-popover p-4 shadow-pop"
            onClick={(e) => e.stopPropagation()}
          >
            <DialogCloseButton onClick={() => setEscribiendo(null)} />
            <div className="mb-3 pr-8">
              <h3 className="font-semibold">
                Escribir a {escribiendo.name}
              </h3>
            </div>
            <StartConversation
              contactId={escribiendo.id}
              onStarted={() => {
                const contactId = escribiendo.id;
                setEscribiendo(null);
                // La Bandeja resuelve por CONTACTO (`?contact=`), no por
                // conversación: con `?conversation=` no seleccionaría nada.
                router.push(`/bandeja?contact=${contactId}`);
              }}
            />
          </div>
        </div>
      )}

      {importando && (
        <ImportContactsDialog canConfigure={canConfigure}
          onClose={() => setImportando(false)}
          onImported={() => void refetch()}
        />
      )}

      {creando && (
        <NewContactDialog
          onClose={() => setCreando(false)}
          onCreated={() => {
            setCreando(false);
            void refetch();
          }}
          onOpenExisting={(contactId) => {
            setCreando(false);
            router.push(`/bandeja?contact=${contactId}`);
          }}
        />
      )}
    </div>
  );
}

function EditDialog({
  contact,
  canConfigure,
  onClose,
  onSave,
}: {
  contact: ContactDto;
  onClose: () => void;
  canConfigure: boolean;
  onSave: (patch: { name: string; notes: string; aiPaused?: boolean; optedOut?: boolean; whatsappConsent?: ConsentSource | null }) => Promise<string | null>;
}) {
  const [name, setName] = useState(contact.name);
  const [notes, setNotes] = useState(contact.notes ?? "");
  const [aiPaused, setAiPaused] = useState(contact.aiPaused ?? false);
  const [optedOut, setOptedOut] = useState(contact.optedOut ?? false);
  const consentInicial: ConsentSource | "none" = contact.whatsappConsentAt ? (contact.whatsappConsentSource ?? "otro") : "none";
  const [consent, setConsent] = useState<ConsentSource | "none">(consentInicial);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-overlay p-4"
      onClick={onClose}
    >
      <div
        className="relative max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-lg border bg-popover p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <DialogCloseButton onClick={onClose} />
        <h3 className="mb-4 pr-8 font-semibold">Editar contacto</h3>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="edit-name" required>Nombre</Label>
            <Input
              id="edit-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium" htmlFor="edit-notes">
              Notas
            </label>
            <Textarea
              id="edit-notes"
              rows={4}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          <ContactTags contactId={contact.id} />
          {/* 027 */}
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={aiPaused}
              onChange={(e) => setAiPaused(e.target.checked)}
              className="mt-0.5 accent-primary"
            />
            <span>
              El agente no le responde
              <span className="block text-[11px] text-text-3">
                Sus mensajes llegan a la Bandeja y los atiendes tú.
              </span>
            </span>
          </label>
          {/* 037 */}
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={optedOut}
              onChange={(e) => setOptedOut(e.target.checked)}
              className="mt-0.5 accent-primary"
            />
            <span>
              Dado de baja de mensajes automáticos
              <span className="block text-[11px] text-text-3">
                Las automatizaciones no le envían nada. También se marca solo si escribe «baja» o «stop». Tus mensajes
                desde la Bandeja no se bloquean.
              </span>
            </span>
          </label>
          {/* Segmentos: el permiso para promociones. Solo dueño/administrador lo cambia; el resto no ve el control. */}
          {canConfigure && (
            <div className="space-y-1.5" data-testid="consent-field">
              <span className="text-sm font-medium" id="edit-consent-label">Aceptó recibir mensajes de WhatsApp</span>
              <FilterSelect
                value={consent}
                defaultValue="none"
                onChange={(v) => setConsent(v as ConsentSource | "none")}
                ariaLabel="Cómo aceptó recibir mensajes de WhatsApp"
                options={[
                  { value: "none", label: "Sin permiso registrado" },
                  ...CONSENT_SOURCES.map((s) => ({ value: s, label: CONSENT_LABELS[s] })),
                ]}
                placeholder="Sin permiso registrado"
                searchPlaceholder="Buscar…"
                className="w-full"
              />
              <span className="block text-[11px] text-text-3">
                {consentSummary(contact.whatsappConsentAt, contact.whatsappConsentSource)
                  ? `Registrado: ${consentSummary(contact.whatsappConsentAt, contact.whatsappConsentSource)}. `
                  : ""}
                Las campañas de promoción solo escriben a quien aceptó; los seguimientos no lo exigen.
              </span>
            </div>
          )}
        </div>
        {error && (
          <p role="alert" className="mt-3 text-xs text-danger-text">
            {error}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={!name.trim() || guardando}
            onClick={() => {
              setGuardando(true);
              setError(null);
              void onSave({
                name: name.trim(),
                notes,
                // Solo si cambió: mandarlo siempre reescribiría el interruptor
                // de la Bandeja cada vez que alguien corrige un nombre.
                ...(aiPaused !== (contact.aiPaused ?? false) ? { aiPaused } : {}),
                ...(optedOut !== (contact.optedOut ?? false) ? { optedOut } : {}),
                // Solo si cambió (y solo quien puede): así corregir un nombre no reescribe la fecha del permiso.
                ...(canConfigure && consent !== consentInicial ? { whatsappConsent: consent === "none" ? null : consent } : {}),
              }).then(setError).finally(() => setGuardando(false));
            }}
          >
            Guardar
          </Button>
        </div>
      </div>
    </div>
  );
}
