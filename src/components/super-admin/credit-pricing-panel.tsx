"use client";

import { useCallback, useEffect, useState } from "react";
import { UNLIMITED, formatCoins } from "@/lib/credits";
import { formatMoneyCents } from "@/lib/money";
import type { PlanQuotaDto, RateVersionDto } from "@/lib/super-admin-credits";
import { Button } from "@/components/ui/button";
import { DialogCloseButton } from "@/components/ui/dialog-close";
import { Input } from "@/components/ui/input";

/**
 * Tarifas y cuota por plan (Super Admin). Dos tablas que SOLO escriben por la API de Super Admin:
 *  - Tarifas: cuánto cuesta cada consumo cobrable. Cambiar un precio AGREGA una versión (no edita): queda el
 *    historial, con quién, cuándo y por qué. Puede empezar ya o en una fecha futura.
 *  - Cuota por plan: las monedas que trae cada plan al mes (o sin tope). Rige desde el próximo periodo de cada
 *    organización, no reescribe lo ya concedido.
 * Aquí no se calcula dinero: solo se convierte lo que se escribe (monedas con decimales → unidades en el servidor).
 */

const dateFmt = new Intl.DateTimeFormat("es-PE", { dateStyle: "medium", timeStyle: "short" });
const STATUS_LABEL: Record<RateVersionDto["status"], string> = { current: "Vigente", scheduled: "Programada", past: "Anterior" };

async function errorOf(res: Response | null, fallback: string): Promise<string> {
  const d = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
  return d?.error?.message ?? fallback;
}

export function CreditPricingPanel() {
  return (
    <div className="space-y-10" data-testid="pricing-panel">
      <RatesSection />
      <PlanQuotasSection />
    </div>
  );
}

/* ───────────────────────── Tarifas ───────────────────────── */

function RatesSection() {
  const [rates, setRates] = useState<RateVersionDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<RateVersionDto | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/super-admin/credits/rates").catch(() => null);
    if (!res?.ok) return setError("No se pudieron cargar las tarifas.");
    setError(null);
    setRates(((await res.json()) as { rates: RateVersionDto[] }).rates);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const current = (rates ?? []).filter((r) => r.status === "current");
  const scheduledByKey = new Map<string, RateVersionDto[]>();
  for (const r of rates ?? []) if (r.status === "scheduled") scheduledByKey.set(r.key, [...(scheduledByKey.get(r.key) ?? []), r]);
  const visible = showHistory ? (rates ?? []) : current;

  return (
    <section className="space-y-3" data-testid="rates-panel">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-bold tracking-tight">Tarifas</h2>
          <p className="text-sm text-text-3">
            Cuánto cuesta cada consumo cobrable. Un cambio agrega una versión nueva: el historial se conserva y lo ya cobrado no se toca.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => setShowHistory((v) => !v)} data-testid="toggle-rate-history">
          {showHistory ? "Ver solo las vigentes" : "Ver historial"}
        </Button>
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-destructive" data-testid="rates-error">
          {error}
        </p>
      )}

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm" data-testid="rates-table">
          <thead className="bg-subtle text-left text-xs text-text-3">
            <tr>
              <th className="px-3 py-2">Consumo</th>
              <th className="px-3 py-2 text-right">Monedas</th>
              <th className="px-3 py-2">Estado</th>
              <th className="px-3 py-2">Desde</th>
              <th className="px-3 py-2">Quién y por qué</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.id} className={`border-t ${r.status === "past" ? "text-text-3" : ""}`} data-testid="rate-row" data-rate={r.key} data-status={r.status}>
                <td className="px-3 py-2 font-medium">{r.label}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.amount === 0 ? "0 (solo medido)" : formatCoins(r.amount)}</td>
                <td className="px-3 py-2">
                  {STATUS_LABEL[r.status]}
                  {r.status === "current" && (scheduledByKey.get(r.key)?.length ?? 0) > 0 && <span className="ml-1 text-xs text-text-3">· hay una programada</span>}
                </td>
                <td className="px-3 py-2 whitespace-nowrap text-text-3">{dateFmt.format(new Date(r.effectiveFrom))}</td>
                <td className="px-3 py-2 text-xs text-text-3">
                  {r.createdByEmail ?? "Sistema"}
                  {r.note ? ` — ${r.note}` : ""}
                </td>
                <td className="px-3 py-2 text-right">
                  {r.status === "current" && (
                    <Button size="sm" variant="outline" onClick={() => setEditing(r)} data-testid="edit-rate">
                      Cambiar
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {rates && rates.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-text-3" data-testid="rates-empty">
                  Todavía no hay tarifas. Se siembran solas la primera vez que corre el barrido con las monedas encendidas (<code>CREDITS=on</code>).
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <RateDialog
          rate={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </section>
  );
}

/** `datetime-local` (hora del navegador) → ISO con zona; vacío = ahora. */
function localToIso(v: string): string | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function RateDialog({ rate, onClose, onSaved }: { rate: RateVersionDto; onClose: () => void; onSaved: () => void }) {
  const [coins, setCoins] = useState(String(rate.amount / 100));
  const [from, setFrom] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coinsNum = Number(coins.replace(",", "."));
  const invalid = !Number.isFinite(coinsNum) || coinsNum < 0 || note.trim().length < 3;
  const unchanged = Number.isFinite(coinsNum) && Math.round(coinsNum * 100) === rate.amount && !from;

  async function save() {
    if (saving || invalid || unchanged) return;
    setSaving(true);
    setError(null);
    const res = await fetch("/api/super-admin/credits/rates", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: rate.key, coins: coinsNum, note: note.trim(), ...(localToIso(from) ? { effectiveFrom: localToIso(from) } : {}) }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) return setError(await errorOf(res, "No se pudo guardar la tarifa."));
    onSaved();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-overlay p-4" onClick={onClose} data-testid="rate-dialog">
      <div className="relative w-full max-w-md rounded-lg border bg-popover p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <DialogCloseButton onClick={onClose} />
        <h3 className="pr-8 font-semibold">Cambiar tarifa · {rate.label}</h3>
        <p className="mt-1 text-xs text-text-3">Hoy: {rate.amount === 0 ? "0 (solo medido)" : `${formatCoins(rate.amount)} monedas`}. Se agrega una versión nueva; la anterior queda en el historial.</p>
        <div className="mt-4 space-y-3">
          <div>
            <label className="kicker mb-1 block" htmlFor="rt-coins">Monedas por consumo (0 = solo medido)</label>
            <Input id="rt-coins" inputMode="decimal" value={coins} onChange={(e) => setCoins(e.target.value)} />
          </div>
          <div>
            <label className="kicker mb-1 block" htmlFor="rt-from">Empieza a regir (vacío = ahora)</label>
            <Input id="rt-from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <label className="kicker mb-1 block" htmlFor="rt-note">Motivo</label>
            <Input id="rt-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="Ej. Calibración tras 2 semanas en modo sombra" />
          </div>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm text-destructive" data-testid="rate-error">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end">
          <Button disabled={saving || invalid || unchanged} onClick={() => void save()} data-testid="save-rate">
            {saving ? "Guardando…" : "Guardar versión"}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Cuota mensual por plan ───────────────────────── */

const SOURCE_LABEL: Record<PlanQuotaDto["source"], string> = {
  plan: "guardada en el plan",
  default: "valor provisional",
  none: "el plan no mide",
};

function quotaText(units: number): string {
  return units === UNLIMITED ? "Sin tope" : `${formatCoins(units)} monedas`;
}

function PlanQuotasSection() {
  const [plans, setPlans] = useState<PlanQuotaDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<PlanQuotaDto | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/super-admin/credits/plans").catch(() => null);
    if (!res?.ok) return setError("No se pudieron cargar los planes.");
    setError(null);
    setPlans(((await res.json()) as { plans: PlanQuotaDto[] }).plans);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="space-y-3" data-testid="quotas-panel">
      <div>
        <h2 className="text-base font-bold tracking-tight">Cuota mensual por plan</h2>
        <p className="text-sm text-text-3">
          Las monedas que cada plan incluye al mes. Un cambio rige desde el próximo periodo de cada organización; lo ya concedido este mes no se reescribe.
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-danger-soft bg-danger-tint px-3 py-2 text-sm text-destructive" data-testid="quotas-error">
          {error}
        </p>
      )}

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm" data-testid="quotas-table">
          <thead className="bg-subtle text-left text-xs text-text-3">
            <tr>
              <th className="px-3 py-2">Plan</th>
              <th className="px-3 py-2 text-right">Precio</th>
              <th className="px-3 py-2 text-right">Cuota mensual</th>
              <th className="px-3 py-2">Origen</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {(plans ?? []).map((p) => (
              <tr key={p.id} className={`border-t ${p.active ? "" : "text-text-3"}`} data-testid="quota-row" data-plan={p.slug}>
                <td className="px-3 py-2 font-medium">
                  {p.name}
                  {!p.active && <span className="ml-2 text-xs text-text-3">(inactivo)</span>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{formatMoneyCents(p.priceMonthlyCents, p.currency, "es-PE")}</td>
                <td className="px-3 py-2 text-right tabular-nums" data-testid="quota-value">{quotaText(p.effective)}</td>
                <td className="px-3 py-2 text-xs text-text-3">{SOURCE_LABEL[p.source]}</td>
                <td className="px-3 py-2 text-right">
                  <Button size="sm" variant="outline" onClick={() => setEditing(p)} data-testid="edit-quota">
                    Cambiar
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <QuotaDialog
          plan={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </section>
  );
}

function QuotaDialog({ plan, onClose, onSaved }: { plan: PlanQuotaDto; onClose: () => void; onSaved: () => void }) {
  const [unlimited, setUnlimited] = useState(plan.effective === UNLIMITED);
  const [coins, setCoins] = useState(plan.effective === UNLIMITED ? "" : String(plan.effective / 100));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coinsNum = Number(coins.replace(",", "."));
  const invalid = !unlimited && (coins.trim() === "" || !Number.isFinite(coinsNum) || coinsNum < 0);

  async function save() {
    if (saving || invalid) return;
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/super-admin/credits/plans/${plan.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(unlimited ? { unlimited: true } : { coins: coinsNum }), ...(note.trim() ? { note: note.trim() } : {}) }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) return setError(await errorOf(res, "No se pudo guardar la cuota."));
    onSaved();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-overlay p-4" onClick={onClose} data-testid="quota-dialog">
      <div className="relative w-full max-w-md rounded-lg border bg-popover p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <DialogCloseButton onClick={onClose} />
        <h3 className="pr-8 font-semibold">Cuota mensual · {plan.name}</h3>
        <p className="mt-1 text-xs text-text-3">Hoy: {quotaText(plan.effective)} ({SOURCE_LABEL[plan.source]}). Rige desde el próximo periodo de cada organización.</p>
        <div className="mt-4 space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} data-testid="quota-unlimited" />
            Sin tope (se mide todo, nunca se corta)
          </label>
          {!unlimited && (
            <div>
              <label className="kicker mb-1 block" htmlFor="qt-coins">Monedas al mes</label>
              <Input id="qt-coins" inputMode="decimal" value={coins} onChange={(e) => setCoins(e.target.value)} placeholder="1000" />
            </div>
          )}
          <div>
            <label className="kicker mb-1 block" htmlFor="qt-note">Motivo (opcional)</label>
            <Input id="qt-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm text-destructive" data-testid="quota-error">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end">
          <Button disabled={saving || invalid} onClick={() => void save()} data-testid="save-quota">
            {saving ? "Guardando…" : "Guardar"}
          </Button>
        </div>
      </div>
    </div>
  );
}
