"use client";

import { useCallback, useEffect, useState } from "react";
import { Ban, CheckCircle2, Trash2, UserPlus } from "lucide-react";
import { CaptchaNotice, useCaptcha } from "@/components/auth/captcha";
import { ContactAvatar } from "@/components/avatar";
import { CAPTCHA_ACTIONS, CAPTCHA_HEADER, CAPTCHA_UNAVAILABLE_MESSAGE } from "@/lib/captcha";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog } from "@/components/negocio/modal";

type Member = {
  id: string;
  role: string;
  name: string;
  email: string;
  createdAt: string;
  disabled: boolean;
  isSelf: boolean;
};

export function TeamClient() {
  const [members, setMembers] = useState<Member[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [tempPassword, setTempPassword] = useState("");
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const captcha = useCaptcha();
  const [aEliminar, setAEliminar] = useState<Member | null>(null);
  const [accionError, setAccionError] = useState<string | null>(null);
  const [ocupadoId, setOcupadoId] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    const res = await fetch("/api/settings/team").catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { members: Member[] };
    setMembers(data.members);
  }, []);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  async function mensajeDe(res: Response | null, porDefecto: string) {
    const data = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
    return data?.error?.message ?? porDefecto;
  }

  async function alternar(m: Member) {
    setAccionError(null);
    setOcupadoId(m.id);
    const res = await fetch(`/api/settings/team/${m.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ disabled: !m.disabled }),
    }).catch(() => null);
    setOcupadoId(null);
    if (!res?.ok) {
      setAccionError(await mensajeDe(res, "No se pudo cambiar el estado de la cuenta"));
      return;
    }
    void refetch();
  }

  async function eliminar(m: Member) {
    const res = await fetch(`/api/settings/team/${m.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) throw new Error(await mensajeDe(res, "No se pudo eliminar la cuenta"));
    void refetch();
  }

  function generatePassword() {
    const alphabet =
      "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = new Uint32Array(14);
    crypto.getRandomValues(bytes);
    setTempPassword(
      Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("")
    );
  }

  async function create() {
    setError(null);
    setCreated(null);
    setSaving(true);
    // Token invisible de un solo uso, nuevo en cada alta.
    const token = captcha.enabled ? await captcha.execute(CAPTCHA_ACTIONS.teamSignup) : null;
    if (captcha.enabled && !token) {
      setSaving(false);
      setError(CAPTCHA_UNAVAILABLE_MESSAGE);
      return;
    }
    const res = await fetch("/api/settings/team", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { [CAPTCHA_HEADER]: token } : {}),
      },
      body: JSON.stringify({ name, email, password: tempPassword }),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(data?.error?.message ?? "No se pudo crear la cuenta");
      return;
    }
    setCreated({ email, password: tempPassword });
    setName("");
    setEmail("");
    setTempPassword("");
    void refetch();
  }

  return (
    <div className="max-w-2xl space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Crear cuenta de equipo</CardTitle>
          <CardDescription>
            Sin correos ni invitaciones: comparte tú mismo la contraseña
            temporal con tu compañero (se muestra UNA sola vez).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="team-name" required>Nombre</Label>
              <Input
                id="team-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="team-email" required>Correo</Label>
              <Input
                id="team-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="team-password" required>Contraseña temporal</Label>
            <div className="flex gap-2">
              <Input
                id="team-password"
                value={tempPassword}
                onChange={(e) => setTempPassword(e.target.value)}
                placeholder="mínimo 8 caracteres"
              />
              <Button variant="outline" onClick={generatePassword}>
                Generar
              </Button>
            </div>
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {created && (
            <div className="rounded-md border border-success-soft bg-success-tint p-3 text-sm">
              <p className="font-medium text-success-text">Cuenta creada ✓</p>
              <p className="mt-1 text-success-text opacity-90">
                Comparte estos datos ahora (no se volverán a mostrar):
                <br />
                <code>{created.email}</code> · contraseña{" "}
                <code>{created.password}</code>
              </p>
            </div>
          )}
          <Button
            disabled={
              saving || !name.trim() || !email.trim() || tempPassword.length < 8
            }
            onClick={() => void create()}
          >
            <UserPlus className="h-4 w-4" />
            {saving ? "Creando…" : "Crear cuenta"}
          </Button>
          <CaptchaNotice captcha={captcha} />
        </CardContent>
      </Card>

      <div className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Miembros
        </p>
        {members.map((m) => (
          <div
            key={m.id}
            className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3"
          >
            <ContactAvatar name={m.name} seed={m.id} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{m.name}</p>
              <p className="text-xs text-muted-foreground">{m.email}</p>
            </div>
            {m.disabled && <Badge variant="warning">Deshabilitada</Badge>}
            <Badge variant={m.role === "owner" ? "default" : "secondary"}>
              {m.role === "owner" ? "Propietario" : "Miembro"}
            </Badge>
            {m.role !== "owner" && !m.isSelf && (
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={ocupadoId === m.id}
                  onClick={() => void alternar(m)}
                >
                  {m.disabled ? <CheckCircle2 className="h-4 w-4" /> : <Ban className="h-4 w-4" />}
                  {m.disabled ? "Habilitar" : "Deshabilitar"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={ocupadoId === m.id}
                  className="text-danger-text hover:text-danger-text"
                  onClick={() => setAEliminar(m)}
                >
                  <Trash2 className="h-4 w-4" /> Eliminar
                </Button>
              </div>
            )}
          </div>
        ))}
        {accionError && <p role="alert" className="text-sm text-destructive">{accionError}</p>}
      </div>
      {aEliminar && (
        <ConfirmDialog
          title="Eliminar cuenta"
          message={
            <>
              Se eliminará la cuenta de <strong>{aEliminar.name}</strong> ({aEliminar.email}) y dejará de poder entrar.
              Esta acción no se puede deshacer. Si solo quieres que no entre por ahora, usa «Deshabilitar».
            </>
          }
          confirmLabel="Eliminar cuenta"
          onConfirm={() => eliminar(aEliminar)}
          onClose={() => setAEliminar(null)}
        />
      )}
    </div>
  );
}
