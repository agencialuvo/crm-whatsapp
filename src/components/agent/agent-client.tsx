"use client";

import { useCallback, useEffect, useState } from "react";
import { HeaderTools } from "@/components/header-tools";
import Link from "next/link";
import { Cable, Plus, Sparkles, Trash2 } from "lucide-react";
import { BrainStatusCard } from "@/components/agent/brain-status-card";
import { IgnoredNumbersCard } from "@/components/agent/ignored-numbers-card";
import { PacingCard, type StoredPacing } from "@/components/agent/pacing-card";
import type { AgentPacing, AgentPacingInput } from "@/lib/agent/pacing";
import { AGENT_KB_LIMITS, AGENT_PROFILE_LABELS, AGENT_PROFILE_LIMITS, friendlyProfileError, profileOverflows, type AgentProfileTextField } from "@/lib/agent/profile-limits";
import { CharCounter } from "@/components/agent/char-counter";
import { LabelWithHelp } from "@/components/agent/help-tip";
import {
  externalAnswerLabel,
  externalAnswering,
  externalDown,
  type BrainStatusDto,
} from "@/lib/brain-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

type Profile = {
  enabled: boolean;
  name: string;
  tone: string | null;
  instructions: string | null;
  escalationRules: string | null;
  greeting: string | null;
};

type KbEntry = {
  id: string;
  kind: "qa" | "block";
  question: string | null;
  answer: string | null;
  content: string | null;
};

type KbSize = {
  chars: number;
  warnAt: number;
  limit: number;
  warning: boolean;
  overLimit: boolean;
};

/**
 * Mejora 4 — El mensaje real del servidor (403 de permisos, 422 del tope del conocimiento…) o `null` si salió
 * bien. Una red caída también es un error: antes se pintaba «Guardado ✓» igual.
 */
async function errorDeRespuesta(res: Response | null, porDefecto: string): Promise<string | null> {
  if (res?.ok) return null;
  if (!res) return "No hay conexión con el servidor. Inténtalo de nuevo.";
  const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (data?.error?.message) return friendlyProfileError(data.error.message);
  return res.status === 403 ? "No tienes permiso para cambiar esto." : porDefecto;
}

export function AgentClient({ canConfigure = false }: { canConfigure?: boolean } = {}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  // Ritmo de respuesta: lo guardado (`null` = por defecto) y lo que vale por defecto hoy.
  const [pacing, setPacing] = useState<StoredPacing>({ replyCoalesceMs: null, replyPartPauseMs: null, typingIndicator: null });
  const [pacingDefaults, setPacingDefaults] = useState<AgentPacing | null>(null);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [aiMensaje, setAiMensaje] = useState<string | null>(null);
  const [entries, setEntries] = useState<KbEntry[]>([]);
  const [kbSize, setKbSize] = useState<KbSize | null>(null);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Quién pidió el último guardado: el formulario de Comportamiento repite el resultado junto a SU botón y no el de otros.
  const [saveFromProfile, setSaveFromProfile] = useState(false);
  // «Quién responde»: se refresca solo, porque la última llamada del cerebro
  // externo y su /health cambian sin que nadie toque esta pantalla.
  const [brain, setBrain] = useState<BrainStatusDto | null>(null);

  const loadBrain = useCallback(async () => {
    const b = await fetch("/api/agent/brain-status")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    setBrain(b);
  }, []);

  const refetch = useCallback(async () => {
    const [p, kb, size] = await Promise.all([
      fetch("/api/agent/profile").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/kb").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/kb/size").then((r) => (r.ok ? r.json() : null)),
      loadBrain(),
    ]).catch(() => [null, null, null]);
    if (p) {
      setProfile(p.profile);
      if (p.pacing) setPacing(p.pacing);
      setPacingDefaults(p.pacingDefaults ?? null);
      setAiConfigured(p.aiConfigured);
      setAiMensaje(p.aiMensaje ?? null);
    }
    if (kb) setEntries(kb.entries);
    if (size) setKbSize(size);
  }, [loadBrain]);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  useEffect(() => {
    const id = setInterval(() => void loadBrain(), 30_000);
    return () => clearInterval(id);
  }, [loadBrain]);

  if (!profile) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Cargando…
      </div>
    );
  }

  /** Devuelve si se guardó: el formulario no se reinicia ante un error. */
  async function saveProfile(patch: Partial<Profile> | AgentPacingInput): Promise<boolean> {
    setSaveError(null);
    setSaved(false);
    setSaveFromProfile("instructions" in patch);
    const res = await fetch("/api/agent/profile", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => null);
    const error = await errorDeRespuesta(res, "No se pudo guardar. Inténtalo de nuevo.");
    if (error) {
      setSaveError(error);
      // Lo que muestra la pantalla vuelve a ser lo guardado (p. ej. el interruptor).
      void refetch();
      return false;
    }
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
    void refetch();
    return true;
  }

  // Sin token de IA, este aviso pedía configurarlo aunque contestara un
  // cerebro externo, y eso mentía. Con uno contestando, se dice eso; con uno
  // caído, ya lo dice la tarjeta de arriba.
  const aiCallout = aiConfigured
    ? null
    : brain && externalAnswering(brain)
      ? "externo"
      : brain && externalDown(brain)
        ? null
        : "configurar";

  return (
    <div className="h-full overflow-y-auto">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-6 sm:py-4">
        <h2 className="text-[17px] font-bold tracking-tight">Agente de IA</h2>
        <div className="flex items-center gap-3">
          {saved && <span className="text-xs text-primary">Guardado ✓</span>}
          {saveError && (
            <span role="alert" className="max-w-xs text-xs text-destructive">
              {saveError}
            </span>
          )}
          <span className="text-sm text-muted-foreground">
            {profile.enabled ? "Encendido" : "Apagado"}
          </span>
          {/* El interruptor compartido (#53): el pomo propio de aquí era
              `absolute` sin `left`, arrancaba del centro de la pista y
              encendido quedaba afuera. */}
          {/* Encender exige IA; APAGAR se puede siempre. Con la llave pausada
              (#85) el agente sigue «encendido» sin poder pensar, y un
              interruptor bloqueado dejaría al dueño sin forma de callarlo. */}
          <Switch
            checked={profile.enabled}
            disabled={!canConfigure || (!aiConfigured && !profile.enabled)}
            label="Agente encendido"
            onCheckedChange={(enabled) => void saveProfile({ enabled })}
          />
          <HeaderTools />
        </div>
      </header>

      {brain && (
        <div className="mx-4 mt-4 sm:mx-6 sm:mt-6">
          <BrainStatusCard status={brain} />
        </div>
      )}

      {aiCallout === "externo" && brain && (
        <div className="mx-4 mt-4 rounded-lg border border-brand-soft bg-brand-tint p-5 text-center sm:mx-6 sm:mt-6 sm:p-6">
          <Cable className="mx-auto mb-2 h-8 w-8 text-primary" strokeWidth={1.7} />
          <p className="font-medium">{externalAnswerLabel(brain)}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            No necesitas el agente incluido: el comportamiento y el conocimiento
            que dejes aquí abajo quedan disponibles para tu cerebro externo por
            la API.
          </p>
        </div>
      )}
      {aiCallout === "configurar" && (
        <div className="mx-4 mt-4 rounded-lg border border-brand-soft bg-brand-tint p-5 text-center sm:mx-6 sm:mt-6 sm:p-6">
          <Sparkles className="mx-auto mb-2 h-8 w-8 text-primary" />
          <p className="font-medium">
            {aiMensaje ? "Tu agente no puede contestar" : "Configura tu proveedor de IA para activar el agente"}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {aiMensaje ??
              "Elige el proveedor, el modelo y pega tu llave: sin reiniciar nada."}{" "}
            Mientras tanto puedes dejar listo el comportamiento y el conocimiento aquí
            abajo.
          </p>
          <Link
            href="/ajustes/ia"
            className="mt-3 inline-block text-sm font-medium text-brand-text underline underline-offset-2"
          >
            Ir a Ajustes → IA →
          </Link>
        </div>
      )}

      <div className="grid gap-4 p-4 sm:gap-6 sm:p-6 lg:grid-cols-2">
        <ProfileSection profile={profile} onSave={saveProfile} canEdit={canConfigure} saved={saved && saveFromProfile} saveError={saveFromProfile ? saveError : null} />
        <KbSection
          entries={entries}
          kbSize={kbSize}
          canEdit={canConfigure}
          onChanged={() => void refetch()}
        />
      </div>

      <div className="px-4 pb-4 sm:px-6 sm:pb-6">
        <PacingCard pacing={pacing} defaults={pacingDefaults} canEdit={canConfigure} onSave={saveProfile} />
      </div>

      {/* Una excepción, no el trabajo de todos los días: plegada, al final. */}
      <div className="px-4 pb-4 sm:px-6 sm:pb-6">
        <IgnoredNumbersCard canConfigure={canConfigure} />
      </div>
    </div>
  );
}

function ProfileSection({
  profile,
  onSave,
  canEdit,
  saved,
  saveError,
}: {
  profile: Profile;
  onSave: (patch: Partial<Profile>) => Promise<boolean>;
  /** Mejora 9 — Solo dueño o administrador cambian el comportamiento (el servidor lo exige). */
  canEdit: boolean;
  /** El resultado del último guardado, para decirlo junto al botón (la cabecera puede quedar fuera de vista). */
  saved: boolean;
  saveError: string | null;
}) {
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(profile);
  useEffect(() => setForm(profile), [profile]);

  // Un texto pegado puede pasarse del largo que acepta el servidor: se avisa ANTES de guardar, campo por campo.
  const overflows = profileOverflows(form);
  const overOf = (f: AgentProfileTextField) => overflows.find((o) => o.field === f);
  const nameEmpty = form.name.trim().length === 0;
  const blocked = overflows.length > 0 || nameEmpty;
  const counter = (f: AgentProfileTextField, value: string | null) => (
    <CharCounter length={f === "name" ? (value ?? "").trim().length : (value ?? "").length} max={AGENT_PROFILE_LIMITS[f]} />
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Comportamiento</CardTitle>
        <CardDescription>
          Cómo se presenta y actúa el agente al responder a tus clientes.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <LabelWithHelp htmlFor="agent-name" required help="El nombre con el que el agente se presenta ante tus clientes. Ej.: «Lía» o «Asistente de Barbería Norte».">Nombre del agente</LabelWithHelp>
          <Input
            id="agent-name"
            value={form.name}
            aria-invalid={overOf("name") || nameEmpty ? true : undefined}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
          {counter("name", form.name)}
        </div>
        <div className="space-y-1.5">
          <LabelWithHelp htmlFor="agent-tone" help="La forma de hablar del agente: formal o cercano, si tutea o trata de «usted», si usa emojis. Una frase corta basta.">Tono</LabelWithHelp>
          <Textarea
            id="agent-tone"
            rows={3}
            placeholder="p. ej. cercano y directo, con usted"
            value={form.tone ?? ""}
            aria-invalid={overOf("tone") ? true : undefined}
            onChange={(e) => setForm({ ...form, tone: e.target.value })}
          />
          {counter("tone", form.tone)}
        </div>
        <div className="space-y-1.5">
          <LabelWithHelp htmlFor="agent-instructions" help="Lo que el agente debe hacer y lo que no: cómo atender, qué ofrecer, qué nunca prometer. Escríbelo como si le explicaras el trabajo a un empleado nuevo.">Instrucciones</LabelWithHelp>
          <Textarea
            id="agent-instructions"
            rows={5}
            placeholder="Qué debe y no debe hacer el agente…"
            value={form.instructions ?? ""}
            aria-invalid={overOf("instructions") ? true : undefined}
            onChange={(e) => setForm({ ...form, instructions: e.target.value })}
          />
          {counter("instructions", form.instructions)}
        </div>
        <div className="space-y-1.5">
          <LabelWithHelp htmlFor="agent-escalation" help="Los casos en que el agente debe dejar de responder y pasarte la conversación a una persona: reclamos, pedidos de descuento, temas de salud, etc.">Reglas de escalado</LabelWithHelp>
          <Textarea
            id="agent-escalation"
            rows={3}
            placeholder="Cuándo pasar la conversación a un humano…"
            value={form.escalationRules ?? ""}
            aria-invalid={overOf("escalationRules") ? true : undefined}
            onChange={(e) => setForm({ ...form, escalationRules: e.target.value })}
          />
          {counter("escalationRules", form.escalationRules)}
        </div>
        <div className="space-y-1.5">
          <LabelWithHelp htmlFor="agent-greeting" help="El primer mensaje que recibe un cliente nuevo. Ej.: «¡Hola! Soy Lía, ¿en qué puedo ayudarte?».">Saludo</LabelWithHelp>
          <Input
            id="agent-greeting"
            placeholder="Saludo para conversaciones nuevas"
            value={form.greeting ?? ""}
            aria-invalid={overOf("greeting") ? true : undefined}
            onChange={(e) => setForm({ ...form, greeting: e.target.value })}
          />
          {counter("greeting", form.greeting)}
        </div>
        {canEdit ? (
          <div className="space-y-2">
            <Button
              disabled={saving || blocked}
              onClick={async () => {
                setSaving(true);
                await onSave(form);
                setSaving(false);
              }}
            >
              {saving ? "Guardando…" : "Guardar comportamiento"}
            </Button>
            {blocked && (
              <p role="alert" className="text-xs text-danger-text">
                {nameEmpty
                  ? "El nombre del agente no puede quedar vacío."
                  : `No se puede guardar todavía: ${overflows.map((o) => `«${AGENT_PROFILE_LABELS[o.field]}»`).join(", ")} ${overflows.length === 1 ? "se pasa" : "se pasan"} del largo permitido.`}
              </p>
            )}
            {!blocked && saveError && (
              <p role="alert" className="text-xs text-danger-text">
                No se guardó: {saveError}
              </p>
            )}
            {!blocked && saved && <p role="status" className="text-xs text-primary">Guardado ✓</p>}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            Solo el dueño o un administrador puede cambiar el comportamiento del agente.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function KbSection({
  entries,
  kbSize,
  canEdit,
  onChanged,
}: {
  entries: KbEntry[];
  kbSize: KbSize | null;
  /** Mejora 9 — Solo dueño o administrador editan el conocimiento (el servidor lo exige). */
  canEdit: boolean;
  onChanged: () => void;
}) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [block, setBlock] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Mejora 4 — Lo escrito se conserva si el servidor lo rechaza, y se dice por qué. */
  async function enviar(req: () => Promise<Response>, porDefecto: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await req().catch(() => null);
    const fallo = await errorDeRespuesta(res, porDefecto);
    setBusy(false);
    if (fallo) {
      setError(fallo);
      return false;
    }
    onChanged();
    return true;
  }

  async function addQa() {
    if (!question.trim() || !answer.trim()) return;
    const ok = await enviar(
      () =>
        fetch("/api/kb", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "qa", question, answer }),
        }),
      "No se pudo agregar la pregunta."
    );
    if (ok) {
      setQuestion("");
      setAnswer("");
    }
  }

  async function addBlock() {
    if (!block.trim()) return;
    const ok = await enviar(
      () =>
        fetch("/api/kb", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "block", content: block }),
        }),
      "No se pudo agregar el bloque."
    );
    if (ok) setBlock("");
  }

  async function remove(id: string) {
    await enviar(() => fetch(`/api/kb/${id}`, { method: "DELETE" }), "No se pudo eliminar la entrada.");
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle>Knowledge base</CardTitle>
            <CardDescription>
              La única fuente de verdad del agente: lo que no está aquí, no lo
              afirma.
            </CardDescription>
          </div>
          {kbSize && (
            <Badge variant={kbSize.overLimit ? "destructive" : kbSize.warning ? "warning" : "secondary"}>
              {kbSize.chars.toLocaleString("es-MX")} / {kbSize.limit.toLocaleString("es-MX")} caracteres
            </Badge>
          )}
        </div>
        {kbSize?.overLimit ? (
          <p className="text-xs text-destructive">
            El conocimiento pasa del máximo: el agente solo lee las primeras entradas que caben y no puedes
            agregar más. Acorta o borra entradas.
          </p>
        ) : (
          kbSize?.warning && (
            <p className="text-xs text-warning-text">
              El agente lee todo el conocimiento en cada mensaje: mientras más largo, más cuesta cada respuesta.
              Considera depurar entradas.
            </p>
          )
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
            {error}
          </p>
        )}
        {!canEdit && (
          <p className="text-xs text-muted-foreground">
            Solo el dueño o un administrador puede cambiar el conocimiento del agente.
          </p>
        )}
        {canEdit && (
        <>
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-sm font-medium">Nueva pregunta / respuesta</p>
          <LabelWithHelp htmlFor="kb-question" help="Lo que suelen preguntar tus clientes, tal como lo escribirían. Ej.: «¿Hacen envíos a provincia?».">Pregunta</LabelWithHelp>
          <Input
            id="kb-question"
            placeholder="Pregunta (p. ej. ¿Hacen envíos?)"
            value={question}
            aria-invalid={question.trim().length > AGENT_KB_LIMITS.question ? true : undefined}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <CharCounter length={question.trim().length} max={AGENT_KB_LIMITS.question} />
          <LabelWithHelp htmlFor="kb-answer" help="La respuesta oficial que el agente dará a esa pregunta. Sé claro y completo: precios, plazos, condiciones.">Respuesta</LabelWithHelp>
          <Textarea
            id="kb-answer"
            placeholder="Respuesta"
            rows={2}
            value={answer}
            aria-invalid={answer.trim().length > AGENT_KB_LIMITS.answer ? true : undefined}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <CharCounter length={answer.trim().length} max={AGENT_KB_LIMITS.answer} />
          <Button
            size="sm"
            onClick={() => void addQa()}
            disabled={busy || !question.trim() || !answer.trim() || question.trim().length > AGENT_KB_LIMITS.question || answer.trim().length > AGENT_KB_LIMITS.answer}
          >
            <Plus className="h-4 w-4" /> Agregar P/R
          </Button>
        </div>

        <div className="space-y-2 rounded-md border p-3">
          <p className="text-sm font-medium">Nuevo bloque de texto libre</p>
          <LabelWithHelp htmlFor="kb-block" help="Información general que el agente puede consultar sin que haya una pregunta exacta: horarios, dirección, políticas de cambios o cancelación.">Texto libre</LabelWithHelp>
          <Textarea
            id="kb-block"
            placeholder="Horarios, direcciones, políticas…"
            rows={3}
            value={block}
            aria-invalid={block.trim().length > AGENT_KB_LIMITS.content ? true : undefined}
            onChange={(e) => setBlock(e.target.value)}
          />
          <CharCounter length={block.trim().length} max={AGENT_KB_LIMITS.content} />
          <Button size="sm" onClick={() => void addBlock()} disabled={busy || !block.trim() || block.trim().length > AGENT_KB_LIMITS.content}>
            <Plus className="h-4 w-4" /> Agregar bloque
          </Button>
        </div>
        </>
        )}

        <ul className="space-y-2">
          {entries.map((e) => (
            <li key={e.id} className="flex items-start gap-2 rounded-md border p-3">
              <div className="min-w-0 flex-1 text-sm">
                {e.kind === "qa" ? (
                  <>
                    <p className="font-medium">{e.question}</p>
                    <p className="mt-0.5 text-muted-foreground">{e.answer}</p>
                  </>
                ) : (
                  <p className="whitespace-pre-wrap text-muted-foreground">{e.content}</p>
                )}
              </div>
              {canEdit && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Eliminar entrada"
                  disabled={busy}
                  onClick={() => void remove(e.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </li>
          ))}
          {entries.length === 0 && (
            <p className="py-2 text-center text-xs text-muted-foreground">
              Sin entradas todavía: agrega lo que el agente debe saber.
            </p>
          )}
        </ul>
      </CardContent>
    </Card>
  );
}
