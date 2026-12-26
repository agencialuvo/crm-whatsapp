"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Inbox, Loader2, LocateFixed } from "lucide-react";
import {
  ACCENT_PRESETS,
  accentVariables,
  DEFAULT_BRANDING,
  isValidHex,
  resolveAccentSet,
  type Branding,
} from "@/lib/branding";
import {
  CURRENCY_GROUPS,
  CURRENCY_OPTIONS,
  DEFAULT_CURRENCY,
  type Currency,
} from "@/lib/money";
import { timezoneSelectOptions } from "@/lib/timezones";
import { PeruPhoneInput } from "@/components/settings/peru-phone-input";
import { SocialLinksEditor } from "@/components/settings/social-links-editor";
import {
  EMPTY_PROFILE,
  MODALITIES,
  MODALITY_LABELS,
  PROFILE_LIMITS,
  attendsInPerson,
  type BusinessProfile,
} from "@/lib/business-profile";
import { cn } from "@/lib/utils";
import { BrandLogo } from "@/components/brand-mark";
import { navItemClass } from "@/components/app-nav";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SearchSelect } from "@/components/ui/search-select";

export function BrandingClient({
  favicon = null,
  logo = null,
  initialTimezone,
  sector = null,
  logoSlot = null,
}: {
  /** Rubro del negocio (solo lectura aquí): se cambia en su propia pantalla, si existe. */
  sector?: { name: string; href: string | null } | null;
  /** La tarjeta del logo (se sube por su cuenta): va dentro de «Marca visual y logo», antes de guardar. */
  logoSlot?: React.ReactNode;
  /** Zona horaria vigente del negocio (IANA), resuelta en el servidor. */
  initialTimezone: string;
  /**
   * Logo subido, solo para la vista previa: se sube y se quita en su propia
   * tarjeta. Llega del servidor y no del fetch de abajo a propósito: esa
   * tarjeta hace `router.refresh()` al subir o quitar, la página vuelve a
   * pasar la prop y la vista previa cambia sin recargar. Leído una sola vez
   * al montar, se quedaría con el logo de antes.
   */
  favicon?: Branding["favicon"];
  /** Logo propio (archivo aparte del favicon), también solo para la vista previa. */
  logo?: Branding["logo"];
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [accent, setAccent] = useState<string>(DEFAULT_BRANDING.accent);
  const [currency, setCurrency] = useState<Currency>(DEFAULT_CURRENCY);
  const [timezone, setTimezone] = useState(initialTimezone);
  const tzOptions = useMemo(() => timezoneSelectOptions(initialTimezone), [initialTimezone]);
  const [profile, setProfile] = useState<BusinessProfile>(EMPTY_PROFILE);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void Promise.all([
      fetch("/api/settings/branding").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/settings/business-profile").then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([b, p]: [{ branding: Branding } | null, { profile: BusinessProfile } | null]) => {
        if (b) {
          setName(b.branding.name);
          setAccent(b.branding.accent);
          if (b.branding.currency) setCurrency(b.branding.currency);
        }
        if (p) setProfile(p.profile);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  function patchProfile(next: Partial<BusinessProfile>) {
    setProfile((p) => ({ ...p, ...next }));
    setSaved(false);
  }

  // «Detectar mi ubicación»: coordenadas del navegador → enlace de Google Maps y, si se puede, una dirección sugerida.
  const [locating, setLocating] = useState(false);
  const [geoMsg, setGeoMsg] = useState<string | null>(null);
  const [addressSuggestion, setAddressSuggestion] = useState<string | null>(null);
  const addressRef = useRef(profile.address);
  addressRef.current = profile.address;

  function detectLocation() {
    setGeoMsg(null);
    setAddressSuggestion(null);
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoMsg("Tu navegador no permite detectar la ubicación. Escribe la dirección a mano.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void (async () => {
          const lat = Number(pos.coords.latitude.toFixed(6));
          const lng = Number(pos.coords.longitude.toFixed(6));
          patchProfile({ mapUrl: `https://www.google.com/maps?q=${lat},${lng}` });
          // La dirección legible es un extra: si falla o tarda, el enlace ya quedó y todo sigue editable.
          const res = await fetch(`/api/settings/geocode?lat=${lat}&lng=${lng}`).catch(() => null);
          const data = res?.ok ? ((await res.json().catch(() => null)) as { address: string | null } | null) : null;
          if (data?.address) {
            if (addressRef.current.trim()) setAddressSuggestion(data.address);
            else patchProfile({ address: data.address });
            setGeoMsg("Ubicación detectada. Revisa la dirección y ajústala si hace falta.");
          } else {
            setGeoMsg("Ubicación detectada: se completó el enlace de Google Maps. Escribe la dirección a mano.");
          }
          setLocating(false);
        })();
      },
      (err) => {
        setLocating(false);
        setGeoMsg(
          err.code === err.PERMISSION_DENIED
            ? "No diste permiso para la ubicación. Actívalo en el navegador o escribe la dirección a mano."
            : err.code === err.TIMEOUT
              ? "Tardó demasiado en detectar tu ubicación. Inténtalo de nuevo o escribe la dirección."
              : "No se pudo detectar tu ubicación. Escribe la dirección a mano."
        );
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 }
    );
  }

  const isPreset = accent.toLowerCase() in ACCENT_PRESETS;
  // La vista previa muestra el acento tal como se verá (con el contraste ya
  // ajustado); la barra lateral es azul marino y lleva su propio cálculo.
  const previewSet = resolveAccentSet(accent);

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    const put = (url: string, body: unknown) =>
      fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    // El perfil primero: si un dato público es inválido (correo, enlace) no se guarda nada a medias.
    const profileRes = await put("/api/settings/business-profile", profile);
    if (!profileRes?.ok) {
      const data = (await profileRes?.json().catch(() => null)) as { error?: { message?: string } } | null;
      setSaving(false);
      setError(data?.error?.message ?? "No se pudo guardar el perfil");
      return;
    }
    const res = await put("/api/settings/branding", { name: name.trim(), accent, currency, timezone });
    setSaving(false);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(data?.error?.message ?? "No se pudo guardar");
      return;
    }
    setSaved(true);
    // Re-renderiza el árbol server (layout raíz inyecta el acento y el título)
    router.refresh();
  }

  if (!loaded) return <p className="text-sm text-text-3">Cargando…</p>;

  return (
    <div className="w-full max-w-5xl space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Datos básicos</CardTitle>
          <CardDescription>
            Cómo se llama tu negocio y qué haces. El nombre se ve en toda la interfaz y en el inicio de sesión; la
            descripción alimenta tu Página de negocio.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="brand-name" required>Nombre del negocio</Label>
              <Input
                id="brand-name"
                maxLength={30}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Vocero"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Rubro</Label>
              {sector ? (
                <p className="flex h-9 items-center text-sm">
                  {sector.name}
                  {sector.href && (
                    <Link href={sector.href} className="ml-2 text-xs text-brand-text underline underline-offset-2">
                      Cambiar
                    </Link>
                  )}
                </p>
              ) : (
                <p className="flex h-9 items-center text-sm text-text-3">Sin elegir</p>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="profile-description">Descripción</Label>
            <Textarea
              id="profile-description"
              rows={4}
              maxLength={PROFILE_LIMITS.description}
              value={profile.description}
              onChange={(e) => patchProfile({ description: e.target.value })}
              placeholder="Sobre nosotros: qué haces, para quién y qué te hace distinto."
            />
            <p className="text-xs text-text-3">
              {profile.description.length}/{PROFILE_LIMITS.description}. Opcional; se usa como «Sobre nosotros» si tu
              Página de negocio no escribe el suyo.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="brand-currency">Moneda del negocio</Label>
              <SearchSelect
                id="brand-currency"
                value={currency}
                onChange={(v) => setCurrency(v as Currency)}
                options={CURRENCY_GROUPS.flatMap((g) =>
                  CURRENCY_OPTIONS.filter((c) => c.group === g.id).map((c) => ({
                    value: c.code,
                    label: `${c.code} · ${c.name} (${c.where})`,
                    group: g.label,
                  }))
                )}
                searchPlaceholder="Buscar moneda o país…"
                minListWidth={300}
                triggerClassName="bg-card px-2"
              />
              <p className="text-xs text-text-3">
                Es la única que el Pipeline suma. Los montos en otra moneda se muestran, pero quedan fuera del total.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="brand-timezone">Zona horaria</Label>
              <SearchSelect
                id="brand-timezone"
                value={timezone}
                onChange={setTimezone}
                options={tzOptions}
                searchPlaceholder="Buscar país o ciudad…"
                minListWidth={300}
                triggerClassName="bg-card px-2"
              />
              <p className="text-xs text-text-3">
                Define qué día es «hoy» en Resultados, Caja, Gastos y la agenda. Lo ya registrado no se modifica.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Ubicación y contacto</CardTitle>
          <CardDescription>
            Dónde y cómo te encuentran. Todo es opcional: lo que dejes vacío no se muestra en ningún lado.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-1.5">
            <Label>Modalidad de atención</Label>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Modalidad de atención">
              {MODALITIES.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={profile.modality === m}
                  onClick={() => patchProfile({ modality: m })}
                  className={cn(
                    "rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors",
                    profile.modality === m ? "border-text-2 bg-secondary" : "border-border-strong hover:bg-accent"
                  )}
                >
                  {MODALITY_LABELS[m]}
                </button>
              ))}
            </div>
            <p className="text-xs text-text-3">
              Con «Virtual» no se muestra dirección en tu página pública, y en Agenda la entrega de reuniones pasa al
              frente. Con «Presencial» esa parte de Agenda queda en segundo plano.
            </p>
          </div>

          {attendsInPerson(profile.modality) && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="profile-address">Dirección</Label>
                  <div className="flex gap-2">
                    <Input
                      id="profile-address"
                      maxLength={PROFILE_LIMITS.address}
                      value={profile.address}
                      onChange={(e) => patchProfile({ address: e.target.value })}
                      placeholder="Av. Principal 123, Miraflores, Lima"
                      className="min-w-0 flex-1"
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={locating}
                      onClick={detectLocation}
                      className="shrink-0"
                      title="Detectar mi ubicación"
                      aria-label="Detectar mi ubicación"
                    >
                      {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <LocateFixed className="h-4 w-4" />}
                      <span className="hidden sm:inline">{locating ? "Detectando…" : "Detectar"}</span>
                    </Button>
                  </div>
                  {geoMsg && (
                    <p role="status" className="text-xs text-text-2">
                      {geoMsg}
                    </p>
                  )}
                  {addressSuggestion && (
                    <p className="flex flex-wrap items-center gap-2 text-xs text-text-2">
                      <span>Dirección sugerida: {addressSuggestion}</span>
                      <button
                        type="button"
                        className="text-brand-text underline underline-offset-2"
                        onClick={() => {
                          patchProfile({ address: addressSuggestion.slice(0, PROFILE_LIMITS.address) });
                          setAddressSuggestion(null);
                        }}
                      >
                        Usar esta dirección
                      </button>
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="profile-reference">Referencia</Label>
                  <Input
                    id="profile-reference"
                    maxLength={PROFILE_LIMITS.reference}
                    value={profile.reference}
                    onChange={(e) => patchProfile({ reference: e.target.value })}
                    placeholder="Frente al parque, segundo piso"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="profile-map">Enlace de Google Maps</Label>
                <Input
                  id="profile-map"
                  inputMode="url"
                  maxLength={PROFILE_LIMITS.url}
                  value={profile.mapUrl}
                  onChange={(e) => patchProfile({ mapUrl: e.target.value })}
                  placeholder="https://maps.app.goo.gl/…"
                />
                <p className="text-xs text-text-3">
                  Se completa solo con «Detectar», pero puedes pegar otro enlace.
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="profile-phone">Celular público</Label>
              <PeruPhoneInput id="profile-phone" value={profile.phone} onChange={(phone) => patchProfile({ phone })} />
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={profile.hasWhatsapp}
                  onChange={(e) => patchProfile({ hasWhatsapp: e.target.checked })}
                  className="h-4 w-4 accent-[var(--brand)]"
                />
                Tiene WhatsApp
              </label>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="profile-email">Correo de contacto</Label>
              <Input
                id="profile-email"
                type="email"
                maxLength={PROFILE_LIMITS.email}
                value={profile.email}
                onChange={(e) => patchProfile({ email: e.target.value })}
                placeholder="hola@minegocio.com"
              />
            </div>
          </div>

          {profile.hasWhatsapp && (
            <div className="space-y-1.5">
              <Label htmlFor="profile-wa-message">Mensaje predeterminado de WhatsApp</Label>
              <Textarea
                id="profile-wa-message"
                rows={2}
                maxLength={PROFILE_LIMITS.whatsappMessage}
                value={profile.whatsappMessage}
                onChange={(e) => patchProfile({ whatsappMessage: e.target.value })}
                placeholder="Hola, quisiera más información sobre sus servicios."
              />
              <p className="text-xs text-text-3">
                Opcional. Es el texto que aparece escrito al abrir el chat desde tu página. {profile.whatsappMessage.length}/
                {PROFILE_LIMITS.whatsappMessage}
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Redes sociales</CardTitle>
          <CardDescription>Agrega solo las que uses. Las que no habilites no aparecen en ningún lado.</CardDescription>
        </CardHeader>
        <CardContent>
          <SocialLinksEditor value={profile.socials} onChange={(socials) => patchProfile({ socials })} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Marca visual y activos</CardTitle>
          <CardDescription>
            Tu color se refleja en toda la interfaz. Debajo van el logo (barra lateral, inicio de sesión) y el favicon
            (pestaña del navegador), que son archivos distintos.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label>Color de acento</Label>
            <div className="flex flex-wrap items-center gap-2">
              {Object.entries(ACCENT_PRESETS).map(([hex, preset]) => (
                <button
                  key={hex}
                  onClick={() => setAccent(hex)}
                  title={preset.label}
                  aria-label={preset.label}
                  className={cn(
                    "flex items-center gap-2 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors",
                    accent.toLowerCase() === hex
                      ? "border-text-2 bg-secondary"
                      : "border-border-strong hover:bg-accent"
                  )}
                >
                  <span
                    className="h-4 w-4 rounded-full"
                    style={{ background: resolveAccentSet(hex).accent }}
                  />
                  {preset.label}
                </button>
              ))}
              <label
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors",
                  !isPreset ? "border-text-2 bg-secondary" : "border-border-strong hover:bg-accent"
                )}
              >
                <input
                  type="color"
                  value={isValidHex(accent) ? accent : DEFAULT_BRANDING.accent}
                  onChange={(e) => setAccent(e.target.value)}
                  className="h-4 w-4 cursor-pointer appearance-none border-0 bg-transparent p-0"
                />
                Personalizado
              </label>
            </div>
            <p className="text-xs text-text-3">
              Con un color personalizado, los tonos derivados (hover, fondos
              suaves) se calculan solos y se ajusta el contraste.
            </p>
          </div>

          {/* Vista previa: el bicolor real en miniatura, con el color que se
              está eligiendo (aún sin guardar). A la izquierda la barra, con la
              misma clase (`nav-panel`) y el mismo renglón activo que la de
              verdad; a la derecha la página, con su botón. */}
          <div
            aria-label="Vista previa de la marca"
            className="flex flex-col overflow-hidden rounded-md border border-border-strong sm:flex-row"
          >
            <div
              className="nav-panel shrink-0 bg-subtle p-3 text-foreground sm:w-60"
              style={accentVariables(previewSet) as React.CSSProperties}
            >
              <div className="px-2 pt-0.5">
                <BrandLogo
                  branding={{ name: name.trim() || DEFAULT_BRANDING.name, accent, favicon, logo }}
                />
              </div>
              <span className={cn(navItemClass(true), "mt-3")}>
                <Inbox className="h-[17px] w-[17px] text-brand-fg" strokeWidth={1.8} />
                <span className="flex-1">Bandeja</span>
              </span>
            </div>
            <div
              className="flex flex-1 items-center justify-center border-t border-border-strong bg-background p-4 sm:border-l sm:border-t-0"
              style={accentVariables(previewSet) as React.CSSProperties}
            >
              <span className="rounded-full bg-brand px-3.5 py-1.5 text-xs font-semibold text-brand-fg shadow-sm">
                Botón de ejemplo
              </span>
            </div>
          </div>

        </CardContent>
      </Card>

      {logoSlot && <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">{logoSlot}</div>}

      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={saving || !name.trim()} onClick={() => void save()}>
          {saving ? "Guardando…" : "Guardar perfil"}
        </Button>
        {saved && <p className="text-sm" style={{ color: previewSet.text }}>Perfil guardado ✓</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </div>
  );
}
