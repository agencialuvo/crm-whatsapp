import { and, eq, inArray } from "drizzle-orm";
import { sendWhatsappConfigSchema } from "@/lib/automation";
import { templateVariableGaps, type VariableGap } from "@/lib/automation-reach";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { countVariables } from "@/lib/templates";

export type FlowTemplateGap = { stepId: string; templateId: string; templateName: string; gaps: VariableGap[] };

/**
 * Los pasos de plantilla de un flujo cuyos valores quedarían vacíos con `render` (las variables que ese tipo de flujo
 * conoce). Vacío = todo bien. Lo usan el lanzamiento del rescate de cumpleaños y la validación al activar.
 */
export type FlowTemplateStep = { stepId: string; templateId: string; templateName: string; variableCount: number; variables: string[] | undefined };

/** Los pasos de plantilla de un flujo con su plantilla (para revisar sus valores con distintos datos sin releer). */
export async function loadFlowTemplateSteps(organizationId: string, flowId: string): Promise<FlowTemplateStep[]> {
  const s = schema.automationStep;
  const steps = await getDb()
    .select({ id: s.id, config: s.config })
    .from(s)
    .where(scoped(s.organizationId, organizationId, and(eq(s.flowId, flowId), eq(s.stepType, "send_whatsapp"))));
  const withTemplate = steps
    .map((st) => ({ id: st.id, cfg: sendWhatsappConfigSchema.safeParse(st.config) }))
    .filter((x) => x.cfg.success && x.cfg.data.templateId)
    .map((x) => ({ id: x.id, templateId: x.cfg.data!.templateId!, variables: x.cfg.data!.variables }));
  if (withTemplate.length === 0) return [];
  const t = schema.template;
  const templates = await getDb()
    .select({ id: t.id, name: t.name, body: t.body })
    .from(t)
    .where(scoped(t.organizationId, organizationId, inArray(t.id, [...new Set(withTemplate.map((x) => x.templateId))])));
  const byId = new Map(templates.map((x) => [x.id, x]));
  return withTemplate.flatMap((st) => {
    const tpl = byId.get(st.templateId);
    return tpl
      ? [{ stepId: st.id, templateId: tpl.id, templateName: tpl.name, variableCount: countVariables(tpl.body), variables: st.variables }]
      : [];
  });
}

/** Las plantillas de esos pasos con valores que quedarían vacíos con `render`. */
export function gapsOf(steps: readonly FlowTemplateStep[], render: (raw: string) => string): FlowTemplateGap[] {
  const out: FlowTemplateGap[] = [];
  for (const st of steps) {
    const gaps = templateVariableGaps(st.variableCount, st.variables, render);
    if (gaps.length > 0) out.push({ stepId: st.stepId, templateId: st.templateId, templateName: st.templateName, gaps });
  }
  return out;
}

export async function flowTemplateGaps(
  organizationId: string,
  flowId: string,
  render: (raw: string) => string
): Promise<FlowTemplateGap[]> {
  return gapsOf(await loadFlowTemplateSteps(organizationId, flowId), render);
}
