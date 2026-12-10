"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CalendarClock,
  Clock,
  Braces,
  Headset,
  CircleStop,
  Copy,
  GitBranch,
  Flag,
  ImageIcon,
  MessageCircle,
  MessageSquareReply,
  Pencil,
  Play,
  Plus,
  Tag,
  Trash2,
  Workflow,
  Variable,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { RoleChip } from "@/components/automatizaciones/canvas/role-chip";
import { toneOfStepType } from "@/lib/automation-canvas";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Switch } from "@/components/ui/switch";
import { FlowDialog } from "@/components/automatizaciones/flow-dialog";
import { useLoyaltyMilestones } from "@/components/automatizaciones/use-loyalty-milestones";
import { loyaltyHitoWarning } from "@/lib/automation";
import { HistoryPanel } from "@/components/automatizaciones/history-panel";
import { ManualRunDialog } from "@/components/automatizaciones/manual-run-dialog";
import { FlowReadinessPanel } from "@/components/automatizaciones/flow-readiness-panel";
import { RefreshButton, StatsPanel, useAutomationStats } from "@/components/automatizaciones/stats-panel";
import { FlowCanvasLazy } from "@/components/automatizaciones/canvas/flow-canvas-loader";
import { StepDialog } from "@/components/automatizaciones/step-dialog";
import { apiErrorStatus, apiFetch, describeError } from "@/components/negocio/api";
import { ConfirmDialog } from "@/components/negocio/modal";
import {
  activationBlock,
  describeStep,
  describeTrigger,
  isLoyaltyRewardTrigger,
  reorderPositions,
  sortSteps,
  triggerLabel,
  type FlowDto,
  type StageOption,
  type StepDto,
  type MediaOption,
  type TagOption,
  type TemplateOption,
} from "@/lib/automation-dto";
import { cn } from "@/lib/utils";

type StepDialogState = { step: StepDto | null } | null;

const STEP_ICON: Record<string, typeof Clock> = {
  delay: Clock,
  send_whatsapp: MessageCircle,
  send_media: ImageIcon,
  wait_until: CalendarClock,
  wait_reply: MessageSquareReply,
  add_tag: Tag,
  remove_tag: Tag,
  set_stage: Flag,
  condition: GitBranch,
  switch: GitBranch,
  set_var: Variable,
  code_js: Braces,
  human_handoff: Headset,
  end_flow: CircleStop,
};

/**
 * Automatizaciones — un flujo: su nombre, cuándo se activa y sus reglas, y la secuencia de pasos que
 * ejecuta (en el orden en que se leen, de arriba abajo).
 *
 * Los pasos se agregan, editan, reordenan con las flechas y borran desde aquí. Encender el flujo exige
 * al menos un paso; borrar el último de un flujo encendido lo apaga (lo hace el servidor y aquí se refleja).
 */
export function FlowDetailClient({ flowId }: { flowId: string }) {
  const router = useRouter();
  const [flow, setFlow] = useState<FlowDto | null>(null);
  // Un flujo de «Premio de fidelidad» atado a un hito que el programa ya no tiene nunca se activa: se avisa.
  const loyaltyMilestones = useLoyaltyMilestones(isLoyaltyRewardTrigger(flow?.triggerType));
  const hitoWarning =
    loyaltyMilestones && flow
      ? loyaltyHitoWarning(typeof flow.triggerConfig?.stamps === "number" ? flow.triggerConfig.stamps : null, loyaltyMilestones)
      : null;
  const [steps, setSteps] = useState<StepDto[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [stages, setStages] = useState<StageOption[]>([]);
  const [tags, setTags] = useState<TagOption[]>([]);
  const [media, setMedia] = useState<MediaOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [editingFlow, setEditingFlow] = useState(false);
  // Disparo manual: el diálogo «Ejecutar para un contacto» (solo flujos con disparador Manual y encendidos).
  const [manualRun, setManualRun] = useState(false);
  const [stepDialog, setStepDialog] = useState<StepDialogState>(null);
  const [removeStep, setRemoveStep] = useState<StepDto | null>(null);
  const [removeFlow, setRemoveFlow] = useState(false);
  // Modo Visual: si el lienzo tiene cambios sin guardar, volver al Modo Simple pide confirmación.
  const [canvasDirty, setCanvasDirty] = useState(false);
  const [confirmSimple, setConfirmSimple] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  // El motivo por el que no se pudo cambiar de modo: se muestra junto al lienzo/lista, no arriba de la página.
  const [modeError, setModeError] = useState<string | null>(null);
  const [duplicatingFlow, setDuplicatingFlow] = useState(false);
  const [tab, setTab] = useState<"pasos" | "historial">("pasos");
  const [historyKey, setHistoryKey] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const monitor = useAutomationStats(flowId);
  // Sube cada vez que se guarda un paso: la revisión «¿listo para encender?» se vuelve a pedir.
  const [readinessTick, setReadinessTick] = useState(0);

  const ordered = useMemo(() => sortSteps(steps), [steps]);

  const load = useCallback(async () => {
    setLoadError(null);
    setNotFound(false);
    try {
      const [detail, tpl, st, tg, md] = await Promise.all([
        apiFetch<{ flow: FlowDto; steps: StepDto[] }>(`/api/automations/${flowId}`),
        // Las plantillas y las etapas solo dan nombres: si fallan, el detalle se muestra igual.
        apiFetch<{ templates: TemplateOption[] }>("/api/templates").catch(() => ({ templates: [] as TemplateOption[] })),
        apiFetch<{ stages: StageOption[] }>("/api/pipeline/stages").catch(() => ({ stages: [] as StageOption[] })),
        apiFetch<{ tags: TagOption[] }>("/api/tags").catch(() => ({ tags: [] as TagOption[] })),
        // La biblioteca solo da archivos para «Enviar imagen o video»: si falla, el resto se muestra igual.
        apiFetch<{ medios: MediaOption[] }>("/api/medios").catch(() => ({ medios: [] as MediaOption[] })),
      ]);
      setFlow(detail.flow);
      setSteps(detail.steps);
      setTemplates(tpl.templates);
      setStages(st.stages);
      setTags(tg.tags);
      // `noEnviable` y la variante viajan hasta el selector del paso: sin ellos el filtro de «no enviable» nunca excluía nada.
      setMedia(
        md.medios.map((m) => ({
          id: m.id,
          nombre: m.nombre,
          tipo: m.tipo,
          ruta: m.ruta,
          noEnviable: m.noEnviable,
          varianteEstado: m.varianteEstado,
          varianteError: m.varianteError,
          urlVariante: m.urlVariante,
        }))
      );
    } catch (err) {
      if (apiErrorStatus(err) === 404) setNotFound(true);
      else setLoadError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [flowId]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Cambia entre Modo Simple y Modo Visual. Simple → Visual siempre se puede; Visual → Simple solo si el grafo
   * cabe en una lista (si no, el servidor responde 409 con los motivos y no toca nada).
   */
  async function changeMode(mode: "simple" | "canvas") {
    setModeError(null);
    setModeBusy(true);
    try {
      await apiFetch(`/api/automations/${flowId}/mode`, { method: "POST", json: { mode } });
      setCanvasDirty(false);
      await load();
    } catch (err) {
      setModeError(describeError(err));
    } finally {
      setModeBusy(false);
    }
  }

  // Duplicar: la copia nace pausada y con nombre único; se abre para revisarla.
  async function duplicateThisFlow() {
    setActionError(null);
    setDuplicatingFlow(true);
    try {
      const { flow: copy } = await apiFetch<{ flow: FlowDto }>(`/api/automations/${flowId}/duplicate`, { method: "POST" });
      router.push(`/automatizaciones/${copy.id}`);
    } catch (err) {
      setActionError(describeError(err));
    } finally {
      setDuplicatingFlow(false);
    }
  }

  async function toggleActive(active: boolean) {
    if (!flow) return;
    setActionError(null);
    // La misma regla del servidor, avisada antes de pedirla.
    const block = active ? activationBlock(steps.length, flow.active) : null;
    if (block) {
      setActionError(block);
      return;
    }
    setToggling(true);
    try {
      const { flow: saved } = await apiFetch<{ flow: FlowDto }>(`/api/automations/${flow.id}`, {
        method: "PATCH",
        json: { active },
      });
      setFlow(saved);
    } catch (err) {
      setActionError(describeError(err));
    } finally {
      setToggling(false);
    }
  }

  /** 0117 — «El agente espera a que este flujo termine»: no toca la revisión del grafo ni el encendido del flujo. */
  async function toggleHoldAgent(holdAgent: boolean) {
    if (!flow) return;
    setActionError(null);
    setToggling(true);
    try {
      const { flow: saved } = await apiFetch<{ flow: FlowDto }>(`/api/automations/${flow.id}`, {
        method: "PATCH",
        json: { holdAgent },
      });
      setFlow(saved);
    } catch (err) {
      setActionError(describeError(err));
    } finally {
      setToggling(false);
    }
  }

  /**
   * Renombra desde la cabecera del lienzo. El servidor no toca la revisión de la definición al renombrar, así que el
   * lienzo (aunque tenga cambios sin guardar) sigue pudiendo guardar el grafo sin un 409.
   */
  async function renameFlow(name: string) {
    if (!flow) return;
    try {
      const { flow: saved } = await apiFetch<{ flow: FlowDto }>(`/api/automations/${flow.id}`, { method: "PATCH", json: { name } });
      setFlow((prev) => (prev ? { ...prev, name: saved.name } : saved));
    } catch (err) {
      throw new Error(describeError(err));
    }
  }

  const upsertStep = useCallback((saved: StepDto) => {
    setReadinessTick((n) => n + 1);
    setSteps((prev) => (prev.some((s) => s.id === saved.id) ? prev.map((s) => (s.id === saved.id ? saved : s)) : [...prev, saved]));
  }, []);

  /** Sube o baja un paso: reescribe las posiciones de los que cambian de lugar. */
  async function move(index: number, dir: -1 | 1) {
    const updates = reorderPositions(ordered, index, index + dir);
    if (updates.length === 0) return;
    setActionError(null);
    setReordering(true);
    try {
      for (const u of updates) {
        await apiFetch(`/api/automations/${flowId}/steps/${u.id}`, {
          method: "PATCH",
          json: { positionX: u.positionX, positionY: u.positionY },
        });
      }
      setSteps((prev) =>
        prev.map((s) => {
          const u = updates.find((x) => x.id === s.id);
          return u ? { ...s, positionX: u.positionX, positionY: u.positionY } : s;
        })
      );
    } catch (err) {
      setActionError(describeError(err));
      // Si falló a medias, lo que se ve debe ser lo que hay guardado.
      void load();
    } finally {
      setReordering(false);
    }
  }

  async function deleteStep(step: StepDto) {
    await apiFetch(`/api/automations/${flowId}/steps/${step.id}`, { method: "DELETE" });
    const left = steps.filter((s) => s.id !== step.id);
    setSteps(left);
    // El servidor apaga un flujo encendido que se queda sin pasos.
    if (left.length === 0) setFlow((f) => (f ? { ...f, active: false } : f));
  }

  async function deleteFlow() {
    await apiFetch(`/api/automations/${flowId}`, { method: "DELETE" });
    router.push("/automatizaciones");
  }

  const back = (
    <Link href="/automatizaciones" className="inline-flex items-center gap-1.5 text-sm text-text-3 hover:text-foreground">
      <ArrowLeft className="h-4 w-4" aria-hidden />
      Automatizaciones
    </Link>
  );

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-4" aria-busy aria-label="Cargando">
        <div className="h-24 animate-pulse rounded-lg border bg-subtle" />
        {[0, 1].map((i) => (
          <div key={i} className="h-16 animate-pulse rounded-lg border bg-subtle" />
        ))}
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        {back}
        <div className="rounded-lg border border-dashed border-border-strong bg-card py-8">
          <EmptyState
            icon={Workflow}
            title="Este flujo no existe"
            description="Pudo haberse eliminado, o el enlace no es correcto."
            action={
              <Button onClick={() => router.push("/automatizaciones")}>
                Ver mis automatizaciones
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  if (loadError || !flow) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        {back}
        <div className="rounded-lg border border-danger-soft bg-danger-tint p-4 text-sm text-danger-text">
          <p>{loadError ?? "No se pudo cargar el flujo."}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void load()}>
            Reintentar
          </Button>
        </div>
      </div>
    );
  }

  const block = activationBlock(steps.length, flow.active);

  // El editor visual es una pantalla propia: llena el área bajo el título (la hoja de la página no se desplaza) y
  // todo lo demás (datos del flujo, estadísticas, pestañas) se resuelve desde su barra flotante.
  const immersive = flow.editorMode === "canvas" && tab === "pasos";

  return (
    <div className={immersive ? "absolute inset-0 z-10 overflow-hidden bg-background" : "mx-auto max-w-5xl space-y-5"}>
      {!immersive && (
      <>
      {back}

      <section className="rounded-lg border border-border-strong bg-card p-4 shadow-sm sm:p-5" aria-label="Datos del flujo">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="break-words text-lg font-bold tracking-tight">{flow.name}</h3>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <RoleChip tone="trigger" />
              <Badge variant="secondary">{triggerLabel(flow.triggerType)}</Badge>
              <span className="text-sm text-text-2">{flow.triggerSummary ?? describeTrigger(flow.triggerType, flow.triggerConfig, stages, null, tags)}</span>
            </div>
            {hitoWarning && (
              <p role="alert" className="mt-2 max-w-prose rounded-md border border-warning-soft bg-warning-tint px-3 py-2 text-xs text-warning-text">
                {hitoWarning}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {flow.triggerType === "manual" && (
              <Button
                size="sm"
                onClick={() => setManualRun(true)}
                disabled={!flow.active}
                title={flow.active ? undefined : "Enciende el flujo para poder ejecutarlo"}
              >
                <Play className="h-4 w-4" aria-hidden />
                Ejecutar para un contacto
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setEditingFlow(true)}>
              <Pencil className="h-4 w-4" aria-hidden />
              Editar
            </Button>
            <Button variant="outline" size="sm" disabled={duplicatingFlow} onClick={() => void duplicateThisFlow()}>
              <Copy className="h-4 w-4" aria-hidden />
              {duplicatingFlow ? "Duplicando…" : "Duplicar"}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setRemoveFlow(true)}>
              <Trash2 className="h-4 w-4 text-danger-text" aria-hidden />
              Eliminar flujo
            </Button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
          <Switch
            checked={flow.active}
            // Sin pasos no se puede encender; apagar siempre se puede.
            disabled={toggling || block !== null}
            label={`${flow.active ? "Apagar" : "Encender"} el flujo`}
            onCheckedChange={(v) => void toggleActive(v)}
          />
          {flow.active ? <Badge variant="success">Activo</Badge> : <Badge variant="secondary">Pausado</Badge>}
          <p className="text-xs text-text-3">
            {block ?? (flow.active ? "Se ejecuta solo cuando pasa lo que lo activa." : "No se ejecutará hasta que lo enciendas.")}
          </p>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Switch
            checked={flow.holdAgent === true}
            disabled={toggling}
            label="El agente espera a que este flujo termine"
            onCheckedChange={(v) => void toggleHoldAgent(v)}
          />
          <p className="text-xs text-text-3">
            {flow.holdAgent
              ? "Mientras este flujo esté en marcha con un cliente, el agente no le contesta; al terminar (o a los 10 minutos como máximo) retoma lo pendiente. Si el flujo espera su respuesta, el agente sigue callado."
              : "El agente puede contestar mientras el flujo sigue; casi siempre habla justo después del primer mensaje."}
          </p>
        </div>
        <FlowReadinessPanel flowId={flow.id} reloadKey={`${flow.active}|${flow.updatedAt}|${steps.map((s) => s.id).join(",")}|${readinessTick}`} />
      </section>

      {actionError && (
        <p
          role="alert"
          className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text"
        >
          {actionError}
        </p>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-[15px] font-bold tracking-tight">Estado del motor</h3>
          <RefreshButton
            loading={monitor.loading || historyLoading}
            updatedAt={monitor.updatedAt}
            onClick={() => {
              void monitor.reload();
              setHistoryKey((k) => k + 1);
            }}
          />
        </div>
        <StatsPanel
          stats={monitor.stats}
          error={monitor.error}
          loading={monitor.loading}
          onRetry={() => void monitor.reload()}
          scope="de este flujo"
        />
      </div>

      <div role="tablist" aria-label="Secciones del flujo" className="flex gap-1 border-b">
        {(
          [
            ["pasos", flow.editorMode === "canvas" ? "Lienzo" : "Pasos"],
            ["historial", "Historial"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`tab-${value}`}
            aria-selected={tab === value}
            aria-controls={`panel-${value}`}
            onClick={() => setTab(value)}
            className={cn(
              "-mb-px border-b-2 px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === value ? "border-brand text-foreground" : "border-transparent text-text-3 hover:text-foreground"
            )}
          >
            {label}
          </button>
        ))}
      </div>
      </>
      )}

      {tab === "historial" && (
        <div role="tabpanel" id="panel-historial" aria-labelledby="tab-historial">
          <HistoryPanel flowId={flowId} refreshKey={historyKey} onLoadingChange={setHistoryLoading} />
        </div>
      )}

      {tab === "pasos" && flow.editorMode === "canvas" && (
        <section id="panel-pasos" role="tabpanel" aria-labelledby="tab-pasos" aria-label="Lienzo del flujo" className="h-full">
          <FlowCanvasLazy
            flowId={flow.id}
            flowName={flow.name}
            notice={modeError ?? actionError}
            onBack={() => router.push("/automatizaciones")}
            onHistory={() => setTab("historial")}
            onEditFlow={() => setEditingFlow(true)}
            onRenameFlow={renameFlow}
            onRunManual={flow.triggerType === "manual" ? () => setManualRun(true) : undefined}
            onDeleteFlow={() => setRemoveFlow(true)}
            onToggleActive={(v) => void toggleActive(v)}
            toggleDisabled={toggling || block !== null}
            active={flow.active}
            holdAgent={flow.holdAgent === true}
            onToggleHoldAgent={(v) => void toggleHoldAgent(v)}
            templates={templates}
            tags={tags}
            stages={stages}
            media={media}
            onTagCreated={(t) => setTags((prev) => (prev.some((x) => x.id === t.id) ? prev : [...prev, t]))}
            onFlowChanged={() => void load()}
            onDirtyChange={setCanvasDirty}
            onBackToSimple={() => (canvasDirty ? setConfirmSimple(true) : void changeMode("simple"))}
          />
        </section>
      )}

      {tab === "pasos" && flow.editorMode !== "canvas" && (
      <section id="panel-pasos" role="tabpanel" aria-labelledby="tab-pasos" aria-label="Pasos del flujo" className="max-w-3xl space-y-3">
        {modeError && (
          <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-danger-text">
            {modeError}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-[15px] font-bold tracking-tight">
            Pasos <span className="font-normal text-text-3">({ordered.length})</span>
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={modeBusy} onClick={() => void changeMode("canvas")} title="Dibuja el flujo con ramas y saltos">
              <Workflow className="h-4 w-4" aria-hidden />
              {modeBusy ? "Abriendo…" : "Modo Visual"}
            </Button>
            <Button size="sm" onClick={() => setStepDialog({ step: null })}>
              <Plus className="h-4 w-4" aria-hidden />
              Agregar paso
            </Button>
          </div>
        </div>

        {ordered.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-strong bg-card py-8">
            <EmptyState
              icon={Workflow}
              title="Este flujo aún no tiene pasos"
              description="Agrega un mensaje de WhatsApp o una espera. Los pasos se ejecutan en orden, de arriba abajo."
              action={
                <Button onClick={() => setStepDialog({ step: null })}>
                  <Plus className="h-4 w-4" aria-hidden />
                  Agregar paso
                </Button>
              }
            />
          </div>
        ) : (
          <ol className="space-y-0">
            {ordered.map((step, i) => {
              const { title, detail } = describeStep(step, templates, { tags, stages, media });
              const Icon = STEP_ICON[step.stepType] ?? Workflow;
              const unsupported = !(step.stepType in STEP_ICON);
              return (
                <li key={step.id}>
                  <div
                    className={cn(
                      "flex items-start gap-3 rounded-lg border border-border-strong bg-card p-3 shadow-sm sm:p-4",
                      unsupported && "border-warning-soft bg-warning-tint"
                    )}
                  >
                    <span
                      aria-hidden
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-tint text-sm font-bold text-brand-text"
                    >
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-2 font-medium">
                        <Icon className="h-4 w-4 shrink-0 text-text-3" aria-hidden />
                        <span className="break-words">{title}</span>
                        {!unsupported && <RoleChip tone={toneOfStepType(step.stepType)} />}
                      </p>
                      {detail && <p className="mt-1 break-words text-sm text-text-2">{detail}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Subir el paso ${i + 1}`}
                        title="Subir"
                        disabled={i === 0 || reordering}
                        onClick={() => void move(i, -1)}
                      >
                        <ArrowUp className="h-4 w-4" aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Bajar el paso ${i + 1}`}
                        title="Bajar"
                        disabled={i === ordered.length - 1 || reordering}
                        onClick={() => void move(i, 1)}
                      >
                        <ArrowDown className="h-4 w-4" aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Editar el paso ${i + 1}`}
                        title="Editar"
                        disabled={unsupported}
                        onClick={() => setStepDialog({ step })}
                      >
                        <Pencil className="h-4 w-4" aria-hidden />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Eliminar el paso ${i + 1}`}
                        title="Eliminar"
                        onClick={() => setRemoveStep(step)}
                      >
                        <Trash2 className="h-4 w-4 text-danger-text" aria-hidden />
                      </Button>
                    </div>
                  </div>
                  {i < ordered.length - 1 && (
                    <div aria-hidden className="ml-7 h-4 w-px bg-border-strong" />
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>
      )}

      {manualRun && <ManualRunDialog flowId={flow.id} flowName={flow.name} onClose={() => setManualRun(false)} onStarted={() => setHistoryKey((k) => k + 1)} />}

      {editingFlow && (
        <FlowDialog
          flow={flow}
          stages={stages}
          tags={tags}
          onClose={() => setEditingFlow(false)}
          onSaved={(saved) => {
            setFlow(saved);
            setEditingFlow(false);
          }}
        />
      )}

      {stepDialog && (
        <StepDialog
          flowId={flow.id}
          step={stepDialog.step}
          steps={steps}
          templates={templates}
          tags={tags}
          stages={stages}
          media={media}
          triggerType={flow.triggerType}
          onTagCreated={(t) => setTags((prev) => (prev.some((x) => x.id === t.id) ? prev : [...prev, t]))}
          onClose={() => setStepDialog(null)}
          onSaved={(saved) => {
            upsertStep(saved);
            setStepDialog(null);
          }}
        />
      )}

      {removeStep && (
        <ConfirmDialog
          title="Eliminar paso"
          message={
            <>
              ¿Eliminar <strong>{describeStep(removeStep, templates, { tags, stages, media }).title}</strong>? Los mensajes de este paso que
              estén pendientes dejarán de salir.
              {steps.length === 1 && flow.active && " Como es el único paso, el flujo se apagará."} Esta acción no se
              puede deshacer.
            </>
          }
          confirmLabel="Eliminar"
          onClose={() => setRemoveStep(null)}
          onConfirm={() => deleteStep(removeStep)}
        />
      )}

      {confirmSimple && (
        <ConfirmDialog
          title="Cambios sin guardar"
          message="Hay cambios en el lienzo que no se han guardado. Si vuelves al Modo Simple ahora, se descartan."
          confirmLabel="Descartar y volver"
          onClose={() => setConfirmSimple(false)}
          onConfirm={() => changeMode("simple")}
        />
      )}

      {removeFlow && (
        <ConfirmDialog
          title="Eliminar flujo"
          message={
            <>
              ¿Eliminar <strong>{flow.name}</strong>? Se borran también sus pasos, los mensajes pendientes y su
              historial de ejecución. Esta acción no se puede deshacer.
            </>
          }
          confirmLabel="Eliminar"
          onClose={() => setRemoveFlow(false)}
          onConfirm={deleteFlow}
        />
      )}
    </div>
  );
}
