"use client";

import { useState } from "react";
import { Facebook, Globe, Instagram, Linkedin, Plus, Send, X, Youtube } from "lucide-react";
import { SOCIAL_KEYS, type SocialKey, type Socials } from "@/lib/business-page";
import { PROFILE_LIMITS } from "@/lib/business-profile";
import { Input } from "@/components/ui/input";

/** TikTok no viene en el paquete de íconos: el logo de la nota musical, en una sola ruta. */
function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <path d="M16.6 2h-3.2v13.1a2.9 2.9 0 1 1-2.9-2.9c.3 0 .6 0 .9.1V9a6.1 6.1 0 1 0 5.2 6V8.6a7.4 7.4 0 0 0 4.3 1.4V6.8a4.3 4.3 0 0 1-4.3-4.8Z" />
    </svg>
  );
}

/** X (antes Twitter): la «X» del logo. */
function XIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <path d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.78L17.75 3Zm-1.08 16.15h1.7L7.4 4.75H5.57l11.1 14.4Z" />
    </svg>
  );
}

const ICONS: Record<SocialKey, React.ComponentType<{ className?: string }>> = {
  instagram: Instagram,
  facebook: Facebook,
  tiktok: TikTokIcon,
  youtube: Youtube,
  telegram: Send,
  x: XIcon,
  linkedin: Linkedin,
  website: Globe,
};

/** Color de marca de cada red. TikTok y X son negros en su marca: usan el color del texto para verse también en oscuro. */
const COLORS: Record<SocialKey, string> = {
  instagram: "#E4405F",
  facebook: "#1877F2",
  tiktok: "currentColor",
  youtube: "#FF0000",
  telegram: "#26A5E4",
  x: "currentColor",
  linkedin: "#0A66C2",
  website: "#6B7280",
};

const tint = (key: SocialKey) =>
  COLORS[key] === "currentColor" ? undefined : `color-mix(in srgb, ${COLORS[key]} 12%, transparent)`;

const PLACEHOLDERS: Record<SocialKey, string> = {
  instagram: "https://instagram.com/minegocio",
  facebook: "https://facebook.com/minegocio",
  tiktok: "https://tiktok.com/@minegocio",
  youtube: "https://youtube.com/@minegocio",
  telegram: "https://t.me/minegocio",
  x: "https://x.com/minegocio",
  linkedin: "https://linkedin.com/company/minegocio",
  website: "https://minegocio.com",
};

const ORDER = Object.keys(SOCIAL_KEYS) as SocialKey[];

/** Solo el dibujo de la red (para la página pública, donde el contenedor lo pone quien lo usa). */
export function SocialIcon({ network, className }: { network: SocialKey; className?: string }) {
  const Icon = ICONS[network];
  return <Icon className={className} />;
}

/** El ícono de una red con su color de marca (el mismo de Perfil), para reutilizarlo en otras pantallas. */
export function SocialBadge({ network }: { network: SocialKey }) {
  const Icon = ICONS[network];
  return (
    <span
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-secondary text-foreground"
      style={{ color: COLORS[network], backgroundColor: tint(network) }}
      title={SOCIAL_KEYS[network]}
    >
      <Icon className="h-4 w-4" />
    </span>
  );
}

/**
 * Redes sociales a demanda: solo se ven las que el negocio habilita (y las que ya traen un enlace guardado). Quitar una
 * red la saca de la lista y borra su enlace al guardar.
 */
export function SocialLinksEditor({ value, onChange }: { value: Socials; onChange: (next: Socials) => void }) {
  // Las que ya tienen enlace arrancan habilitadas; el resto se agrega con su botón.
  const [active, setActive] = useState<SocialKey[]>(() => ORDER.filter((k) => !!value[k]));
  const available = ORDER.filter((k) => !active.includes(k));

  function add(key: SocialKey) {
    setActive((a) => ORDER.filter((k) => k === key || a.includes(k)));
  }
  function remove(key: SocialKey) {
    setActive((a) => a.filter((k) => k !== key));
    const next = { ...value };
    delete next[key];
    onChange(next);
  }

  return (
    <div className="space-y-3">
      {active.length > 0 && (
        <ul className="grid gap-3 md:grid-cols-2">
          {active.map((key) => {
            const Icon = ICONS[key];
            return (
              <li key={key} className="flex items-center gap-2">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-secondary text-foreground"
                  style={{ color: COLORS[key], backgroundColor: tint(key) }}
                  title={SOCIAL_KEYS[key]}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <Input
                  aria-label={SOCIAL_KEYS[key]}
                  inputMode="url"
                  maxLength={PROFILE_LIMITS.url}
                  value={value[key] ?? ""}
                  onChange={(e) => onChange({ ...value, [key]: e.target.value })}
                  placeholder={PLACEHOLDERS[key]}
                  className="min-w-0 flex-1"
                />
                <button
                  type="button"
                  onClick={() => remove(key)}
                  aria-label={`Quitar ${SOCIAL_KEYS[key]}`}
                  className="shrink-0 rounded-sm p-1.5 text-text-3 hover:bg-accent hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {available.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-text-3">{active.length === 0 ? "Aún no agregas ninguna:" : "Agregar:"}</span>
          {available.map((key) => {
            const Icon = ICONS[key];
            return (
              <button
                key={key}
                type="button"
                onClick={() => add(key)}
                className="flex items-center gap-1.5 rounded-full border border-border-strong px-3 py-1.5 text-[12.5px] font-medium transition-colors hover:bg-accent"
              >
                <Plus className="h-3.5 w-3.5 text-text-3" />
                <span style={{ color: COLORS[key] }} className="text-foreground">
                  <Icon className="h-3.5 w-3.5" />
                </span>
                {SOCIAL_KEYS[key]}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
