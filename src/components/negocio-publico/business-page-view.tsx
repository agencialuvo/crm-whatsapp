"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Heart, Mail, MapPin, MessageCircle, Navigation, Phone, Search, Share2, Star, X } from "lucide-react";
import { BookingDialog, bookingTarget, type BookingTarget } from "@/components/negocio-publico/booking-dialog";
import { iconForOption } from "@/components/negocio-publico/page-icons";
import { SocialIcon } from "@/components/settings/social-links-editor";
import { initialsOf } from "@/lib/booking-staff";
import { PRICING_LABEL } from "@/lib/event-types";
import { durationLabel, groupServices, hasServiceCategories, searchItems, serviceWhatsappHref, visibleBlocks, type PublicBusinessPage } from "@/lib/business-page";
import { money } from "@/lib/salon/format";
import { cn } from "@/lib/utils";

/** El buscador aparece cuando ya cuesta recorrer la lista a ojo. */
const SEARCH_FROM = 4;

/** Un bloque del panel lateral: título en mayúsculas pequeñas y su contenido, sin caja propia (el panel es la caja). */
const Card = ({ title, id, children }: { title: string; id?: string; children: React.ReactNode }) => (
  <section id={id} className="scroll-mt-20 p-5">
    <h2 className="text-sm font-bold uppercase tracking-wide text-text-2">{title}</h2>
    <div className="mt-3 text-sm">{children}</div>
  </section>
);

/** Foto que, si no carga (medio borrado), desaparece en vez de dejar un icono roto. */
function Photo({ src, className }: { src: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className={className} />;
}

/** Logo del negocio; si no tiene (o no carga), la inicial sobre un fondo neutro. */
function Logo({ src, name, className }: { src: string | null; name: string; className: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={`Logo de ${name}`} onError={() => setFailed(true)} className={cn("shrink-0 rounded-xl border bg-card object-contain", className)} />;
  }
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-xl border bg-secondary font-bold text-text-2", className)}>
      {(name.trim().charAt(0) || "N").toUpperCase()}
    </span>
  );
}

/**
 * Galería de la cabecera (como en las referencias de reservas): la principal grande a la izquierda y, a la derecha, una
 * columna de hasta 3 miniaturas de la MISMA altura; la última lleva «+N» si hay más. «Mostrar todas las fotos» abre el visor.
 * En el móvil, la principal y una tira de miniaturas debajo.
 */
function Gallery({ images, name, onOpen }: { images: string[]; name: string; onOpen: (index: number) => void }) {
  const [first, ...rest] = images;
  if (!first) return null;
  const side = rest.slice(0, 3);
  const more = images.length - 1 - side.length;
  const frame = "overflow-hidden rounded-xl bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div className="space-y-2">
      <div className={cn("grid gap-2.5", side.length > 0 && "md:aspect-[2/1] md:grid-cols-[minmax(0,1fr)_minmax(0,0.2fr)]")}>
        <div className="relative min-h-0">
          <button type="button" onClick={() => onOpen(0)} aria-label={`Ver la foto principal de ${name}`} className={cn(frame, "block h-full w-full")}>
            <Photo src={first} className={cn("aspect-[4/3] w-full object-cover", side.length > 0 ? "md:aspect-auto md:h-full" : "sm:aspect-[16/8]")} />
          </button>
          {images.length > 1 && (
            <button
              type="button"
              onClick={() => onOpen(0)}
              className="absolute bottom-4 right-4 rounded-full bg-black/75 px-4 py-2 text-sm font-semibold text-white shadow-md backdrop-blur hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Mostrar todas las fotos
            </button>
          )}
        </div>
        {side.length > 0 && (
          <div className="hidden min-h-0 gap-2.5 md:grid" style={{ gridTemplateRows: `repeat(${side.length}, minmax(0, 1fr))` }}>
            {side.map((src, i) => (
              <button key={src} type="button" onClick={() => onOpen(i + 1)} aria-label={`Ver la foto ${i + 2}`} className={cn(frame, "relative min-h-0")}>
                <Photo src={src} className="h-full w-full object-cover" />
                {more > 0 && i === side.length - 1 && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/50 text-2xl font-bold text-white">+{more}</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
      {rest.length > 0 && (
        <ul className="flex gap-2 overflow-x-auto md:hidden" aria-label="Más imágenes">
          {rest.map((src, i) => (
            <li key={src} className="h-16 w-20 shrink-0 overflow-hidden rounded-lg">
              <button type="button" onClick={() => onOpen(i + 1)} aria-label={`Ver la foto ${i + 2}`} className="h-full w-full">
                <Photo src={src} className="h-full w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Todas las fotos a pantalla completa: flechas (o teclado) para pasar, Escape para cerrar. */
function Lightbox({ images, start, onClose }: { images: string[]; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(Math.min(Math.max(start, 0), images.length - 1));
  const go = (d: number) => setIndex((i) => (i + d + images.length) % images.length);
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") setIndex((i) => (i - 1 + images.length) % images.length);
      else if (e.key === "ArrowRight") setIndex((i) => (i + 1) % images.length);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [images.length, onClose]);
  const src = images[index];
  if (!src) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label="Fotos del negocio" className="fixed inset-0 z-50 flex flex-col bg-black/90 p-3 sm:p-6" onClick={onClose}>
      <div className="flex items-center justify-between text-white" onClick={(e) => e.stopPropagation()}>
        <p className="text-sm font-semibold" aria-live="polite">{index + 1} de {images.length}</p>
        <button type="button" onClick={onClose} aria-label="Cerrar" autoFocus className="inline-flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/15">
          <X className="h-5 w-5" aria-hidden />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center" onClick={(e) => e.stopPropagation()}>
        {images.length > 1 && (
          <button type="button" onClick={() => go(-1)} aria-label="Foto anterior" className="absolute left-0 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70">
            <ChevronLeft className="h-6 w-6" aria-hidden />
          </button>
        )}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={`Foto ${index + 1}`} className="max-h-full max-w-full rounded-lg object-contain" />
        {images.length > 1 && (
          <button type="button" onClick={() => go(1)} aria-label="Foto siguiente" className="absolute right-0 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70">
            <ChevronRight className="h-6 w-6" aria-hidden />
          </button>
        )}
      </div>
      {images.length > 1 && (
        <ul className="mt-3 flex justify-center gap-1.5 overflow-x-auto" onClick={(e) => e.stopPropagation()} aria-label="Miniaturas">
          {images.map((u, i) => (
            <li key={u} className="shrink-0">
              <button type="button" onClick={() => setIndex(i)} aria-label={`Ir a la foto ${i + 1}`} aria-current={i === index} className={cn("h-14 w-16 overflow-hidden rounded-md border-2", i === index ? "border-white" : "border-transparent opacity-60 hover:opacity-100")}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Los rostros de quienes dan el servicio: cuadrados redondeados, con «···» si son más de los que caben. */
function StaffFaces({ staff: all }: { staff: { name: string; photoUrl: string | null }[] }) {
  // Solo quienes tienen foto: sin foto no se pinta nada (ni iniciales). Sin ninguna foto, tampoco la fila.
  const staff = all.filter((p) => !!p.photoUrl);
  if (staff.length === 0) return null;
  const shown = staff.slice(0, 4);
  const extra = staff.length - shown.length;
  return (
    <ul className="mt-3 flex items-center gap-1.5" aria-label={`Lo dan: ${staff.map((p) => p.name).join(", ")}`}>
      {shown.map((p) => (
        <li key={p.name} title={p.name} className="h-10 w-10 overflow-hidden rounded-lg bg-secondary">
          <Photo src={p.photoUrl!} className="h-full w-full object-cover" />
        </li>
      ))}
      {extra > 0 && (
        <li title={staff.slice(4).map((p) => p.name).join(", ")} className="flex h-10 w-10 items-center justify-center rounded-lg bg-card text-text-3 shadow-sm ring-1 ring-border" aria-label={`y ${extra} más`}>
          <span aria-hidden className="text-lg leading-none tracking-widest">···</span>
        </li>
      )}
    </ul>
  );
}

/** Un enlace de reserva en línea se abre como ventana emergente (con clic derecho o Ctrl+clic sigue siendo un enlace normal). */
function openBooking(e: React.MouseEvent, href: string, onBook: (t: BookingTarget) => void) {
  const t = bookingTarget(href);
  if (!t || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  onBook(t);
}

/** Las filas de una lista de servicios: nombre, descripción, rostros, precio, duración y «Agendar». */
function ServiceRows({ services, fallbackHref, whatsappBase, onBook }: { services: PublicBusinessPage["services"]; fallbackHref: (name: string) => string | null; whatsappBase: string | null; onBook: (t: BookingTarget) => void }) {
  return (
    <ul className="divide-y">
      {services.map((s) => {
        // Un solo botón por servicio. «WhatsApp» abre el chat con el servicio escrito (sin número válido, no hay botón).
        // «Agendar» lleva a su reserva; sin reserva en línea abre el WhatsApp del negocio (o las reservas de la página).
        const isWa = s.action === "whatsapp";
        const href = isWa ? serviceWhatsappHref(whatsappBase, s.name) : (s.href ?? fallbackHref(s.name));
        const isCall = !isWa && !!href?.startsWith("tel:");
        return (
        <li key={s.name} className="flex items-start justify-between gap-4 py-5">
          <div className="min-w-0 flex-1">
            <p className="break-words text-lg leading-snug">{s.name}</p>
            {s.description && <p className="mt-1.5 line-clamp-2 max-w-prose text-[15px] leading-snug text-text-3">{s.description}</p>}
            {s.images.length > 0 && (
              <ul className="mt-3 flex flex-wrap gap-2" aria-label={`Fotos de ${s.name}`}>
                {s.images.slice(0, 4).map((src) => (
                  <li key={src} className="h-16 w-16 overflow-hidden rounded-lg bg-secondary">
                    <Photo src={src} className="h-full w-full object-cover" />
                  </li>
                ))}
              </ul>
            )}
            {s.staff.length > 0 && <StaffFaces staff={s.staff} />}
          </div>
          <div className="flex shrink-0 items-start gap-4">
            <div className="text-right">
              <p className="font-bold">{s.priceText}</p>
              {s.durationMinutes ? <p className="text-sm text-text-3">{durationLabel(s.durationMinutes)}</p> : null}
            </div>
            {href ? (
              <a
                href={href}
                {...(href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                onClick={(e) => openBooking(e, href, onBook)}
                aria-label={`${isWa ? "Escribir por WhatsApp sobre" : isCall ? "Llamar para agendar" : "Agendar"} ${s.name}`}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {isWa && <MessageCircle className="h-4 w-4" aria-hidden />}
                {isWa ? "WhatsApp" : "Agendar"}
              </a>
            ) : (
              <span className="inline-flex h-9 w-[5.25rem]" aria-hidden />
            )}
          </div>
        </li>
        );
      })}
    </ul>
  );
}

/** «Hoy» con su horario y «Mostrar semana completa». Sin JavaScript (o antes de montar) se ve la semana entera. */
function HoursBlock({ rows }: { rows: { day: string; text: string }[] }) {
  const [today, setToday] = useState<number | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    // Lunes = 0, como las filas. Se lee ya montado para no desajustar el HTML del servidor.
    setToday((new Date().getDay() + 6) % 7);
    setOpen(false);
  }, []);
  const todayRow = today !== null ? rows[today] : undefined;
  return (
    <div>
      {todayRow && !open && (
        <p className="flex items-baseline justify-between gap-3 text-base">
          <span>Hoy</span>
          <span className={cn("text-right font-medium", todayRow.text === "Cerrado" && "text-text-3")}>{todayRow.text}</span>
        </p>
      )}
      {(open || !todayRow) && (
        <dl id="semana-completa" className="space-y-2">
          {rows.map((h, i) => (
            <div key={h.day} className={cn("flex justify-between gap-3", i === today && "font-bold")}>
              <dt className="flex items-center gap-1.5 text-text-2">
                <Clock className="h-3.5 w-3.5 text-text-3" aria-hidden /> {h.day}
              </dt>
              <dd className={cn("text-right", h.text === "Cerrado" && "text-text-3")}>{h.text}</dd>
            </div>
          ))}
        </dl>
      )}
      {todayRow && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls="semana-completa"
          className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open ? "Ocultar semana completa" : "Mostrar semana completa"}
          <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      )}
    </div>
  );
}

const savedKey = (slug: string) => `vocero:negocio-guardado:${slug}`;

/**
 * Compartir (el menú nativo si existe; si no, copia el enlace) y Guardar. Guardar es un favorito de ESTE navegador
 * (almacenamiento local): no pide cuenta y, si el navegador no lo permite, solo se avisa sin romper nada.
 */
function QuickActions({ slug, name, tagline, compact = false }: { slug: string; name: string; tagline: string | null; compact?: boolean }) {
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    try {
      setSaved(window.localStorage.getItem(savedKey(slug)) === "1");
    } catch {
      /* sin almacenamiento: el botón sigue funcionando en memoria */
    }
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [slug]);
  const say = (text: string) => {
    setNotice(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(null), 2500);
  };
  async function share() {
    const url = window.location.href;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: name, text: tagline ?? name, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      say("Enlace copiado");
    } catch (err) {
      // Cerrar el menú nativo no es un error.
      if (err instanceof DOMException && err.name === "AbortError") return;
      say("No se pudo copiar el enlace");
    }
  }
  function toggleSaved() {
    const next = !saved;
    setSaved(next);
    try {
      if (next) window.localStorage.setItem(savedKey(slug), "1");
      else window.localStorage.removeItem(savedKey(slug));
      say(next ? "Guardado en este dispositivo" : "Quitado de guardados");
    } catch {
      say(next ? "Guardado solo mientras esta página esté abierta" : "Quitado de guardados");
    }
  }
  const btn = "inline-flex h-9 items-center gap-1.5 rounded-md border bg-background px-3 text-sm font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  if (compact) {
    // Barra al hacer scroll: solo los iconos, sin recuadro (como la referencia).
    const ico = "inline-flex h-10 w-10 items-center justify-center rounded-full text-text-3 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
    return (
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => void share()} aria-label="Compartir" title="Compartir" className={ico}>
          <Share2 className="h-6 w-6" aria-hidden />
        </button>
        <button type="button" onClick={toggleSaved} aria-pressed={saved} aria-label={saved ? "Quitar de guardados" : "Guardar"} title={saved ? "Guardado" : "Guardar"} className={ico}>
          <Heart className={cn("h-6 w-6", saved && "fill-current text-danger-text")} aria-hidden />
        </button>
        <span role="status" aria-live="polite" className="sr-only">{notice}</span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => void share()} className={btn}>
        <Share2 className="h-4 w-4" aria-hidden /> Compartir
      </button>
      <button type="button" onClick={toggleSaved} aria-pressed={saved} className={btn}>
        <Heart className={cn("h-4 w-4", saved && "fill-current text-danger-text")} aria-hidden /> {saved ? "Guardado" : "Guardar"}
      </button>
      <span role="status" aria-live="polite" className="inline-flex items-center gap-1 text-xs text-text-3">
        {notice && (<><Check className="h-3.5 w-3.5" aria-hidden />{notice}</>)}
      </span>
    </div>
  );
}

/**
 * La Página de negocio pública. Cada bloque se dibuja SOLO si tiene datos y no se ocultó (`visibleBlocks`): sin huecos,
 * sin texto de relleno y sin sugerencias de otros negocios. Dos columnas en escritorio, apiladas en el móvil; si no hay
 * ningún bloque lateral, el contenido principal ocupa todo el ancho.
 */
export function BusinessPageView({ page }: { page: PublicBusinessPage }) {
  const show = visibleBlocks(page);
  const [query, setQuery] = useState("");
  const shown = useMemo(() => searchItems(page.items, query), [page.items, query]);
  const [serviceQuery, setServiceQuery] = useState("");
  const shownServices = useMemo(() => searchItems(page.services, serviceQuery), [page.services, serviceQuery]);
  const [servicesOpen, setServicesOpen] = useState(true);
  const categorized = useMemo(() => hasServiceCategories(page.services), [page.services]);
  const groups = useMemo(() => (categorized ? groupServices(shownServices) : []), [categorized, shownServices]);
  // Abiertos al empezar: «populares» y la primera categoría; con una búsqueda, todos (para ver lo que coincide).
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const groupOpen = (key: string, index: number) => (serviceQuery.trim() ? true : (openGroups[key] ?? index < 2));
  const [lightbox, setLightbox] = useState<number | null>(null);
  const headRef = useRef<HTMLElement | null>(null);
  const [stuck, setStuck] = useState(false);
  // La cabecera de arriba pasa a la barra compacta cuando el encabezado grande sale de la pantalla.
  useEffect(() => {
    const el = headRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setStuck(!!entry && !entry.isIntersecting), { threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const [booking, setBooking] = useState<BookingTarget | null>(null);
  const serviceFallback = (name: string): string | null => {
    const wa = page.contact.whatsappHref;
    if (wa) return `${wa.split("?")[0]}?text=${encodeURIComponent(`Hola, quiero agendar: ${name}`)}`;
    if (show.events && page.items.length > 0) return "#reservas";
    // Sin reserva en línea ni WhatsApp: el celular del negocio, para que el servicio nunca quede sin botón.
    return page.contact.phoneHref;
  };
  const mainAction = show.events && page.items.length > 0 ? { href: "#reservas", label: "Agendar" } : show.services && page.services.some((s) => s.action === "book" && (s.href || serviceFallback(s.name))) ? { href: "#servicios", label: "Agendar" } : page.contact.whatsappHref ? { href: page.contact.whatsappHref, label: "WhatsApp" } : null;
  const hasSide = show.location || show.about || show.team || show.hours || show.contact || show.policies || show.health || show.amenities || show.reviews;

  return (
    <div className="space-y-5">
      <div
        aria-hidden={!stuck}
        className={cn(
          "fixed inset-x-0 top-0 z-30 bg-card shadow-[0_2px_10px_rgba(0,0,0,0.12)] transition-all duration-200",
          stuck ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-full opacity-0"
        )}
      >
        <div className={cn("mx-auto grid h-[72px] w-full max-w-6xl items-center gap-5 px-4", hasSide ? "lg:grid-cols-[minmax(0,1fr)_21rem]" : "grid-cols-1")}>
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <Logo src={page.logoUrl} name={page.name} className="h-10 w-10 rounded-full text-base sm:h-12 sm:w-12 sm:text-lg" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-bold leading-tight tracking-tight sm:text-xl">{page.name}</p>
              {(page.addressText || page.tagline) && <p className="truncate text-sm text-text-3">{show.location && page.addressText ? page.addressText : page.tagline}</p>}
            </div>
            <div className="hidden shrink-0 sm:block">
              <QuickActions compact slug={page.slug} name={page.name} tagline={page.tagline} />
            </div>
            {mainAction && (
              <a
                href={mainAction.href}
                tabIndex={stuck ? 0 : -1}
                {...(mainAction.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                className={cn("inline-flex h-10 shrink-0 items-center justify-center rounded-lg bg-primary px-4 text-sm sm:h-11 sm:px-6 sm:text-base font-bold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", hasSide && "lg:hidden")}
              >
                {mainAction.label}
              </a>
            )}
          </div>
          {mainAction && hasSide && (
            <a
              href={mainAction.href}
              tabIndex={stuck ? 0 : -1}
              {...(mainAction.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              className="hidden h-12 items-center justify-center rounded-lg bg-primary text-base font-bold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:inline-flex"
            >
              {mainAction.label}
            </a>
          )}
        </div>
      </div>
      <div className={cn("grid gap-5", hasSide && "lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start")}>
        <div className="min-w-0 space-y-5">
          {show.gallery && page.gallery.length > 0 && <Gallery images={page.gallery} name={page.name} onOpen={setLightbox} />}

          <header ref={headRef} className="flex items-start gap-4 rounded-xl border bg-card p-5 shadow-sm">
            <Logo src={page.logoUrl} name={page.name} className="h-16 w-16 text-2xl sm:h-20 sm:w-20" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
              <h1 className="text-2xl font-bold tracking-tight">{page.name}</h1>
              {page.tagline && <p className="mt-1 text-text-2">{page.tagline}</p>}
              {show.location && page.addressText && (
                <p className="mt-2 flex items-start gap-1.5 text-sm text-text-3">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {page.addressText}
                </p>
              )}
              </div>
              {show.reviews && page.reviews && (
                <a href="#resenas" className="flex w-fit items-center gap-2 text-sm hover:opacity-80">
                  <span className="flex" aria-hidden>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Star key={n} className={cn("h-4 w-4", n <= Math.round(page.reviews!.average) ? "fill-current text-amber-500" : "text-border-strong")} />
                    ))}
                  </span>
                  <span className="font-bold">{page.reviews.average.toLocaleString("es", { minimumFractionDigits: 1 })}</span>
                  <span className="text-text-3" aria-hidden>|</span>
                  <span className="text-primary underline underline-offset-2">
                    {page.reviews.count} {page.reviews.count === 1 ? "reseña" : "reseñas"}
                  </span>
                </a>
              )}
              <QuickActions slug={page.slug} name={page.name} tagline={page.tagline} />
            </div>
          </header>

          {show.services && (
            <section id="servicios" aria-label="Servicios" className="scroll-mt-20">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
                <h2 className="text-3xl font-semibold tracking-tight">Servicios</h2>
                {page.services.length >= SEARCH_FROM && (
                  <label className="relative block w-full sm:w-80">
                    <span className="sr-only">Buscar servicios</span>
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-3" aria-hidden />
                    <input
                      type="search"
                      value={serviceQuery}
                      onChange={(e) => setServiceQuery(e.target.value)}
                      placeholder="Buscar servicios"
                      className="h-11 w-full rounded-lg border bg-background pl-9 pr-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </label>
                )}
              </div>
              {shownServices.length === 0 ? (
                <p className="mt-5 rounded-lg border border-dashed p-6 text-center text-sm text-text-3">Ningún servicio coincide con «{serviceQuery.trim()}».</p>
              ) : categorized ? (
                <div>
                  {groups.map((g, i) => {
                    const open = groupOpen(g.key, i);
                    const panel = `grupo-${g.key.replace(/[^a-z0-9]+/gi, "-")}`;
                    return (
                      <div key={g.key} className={cn(i > 0 && "border-t")}>
                        <h3>
                          <button
                            type="button"
                            onClick={() => setOpenGroups((o) => ({ ...o, [g.key]: !open }))}
                            aria-expanded={open}
                            aria-controls={panel}
                            className="flex w-full items-center gap-3 py-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {g.kind === "category" && <ChevronRight className={cn("h-5 w-5 shrink-0 transition-transform", open && "rotate-90")} aria-hidden />}
                            <span className={cn("min-w-0 flex-1 break-words text-xl", g.kind === "category" && "font-bold")}>{g.title}</span>
                            {g.kind === "category" ? (
                              <span className="shrink-0 rounded-full bg-secondary px-2.5 py-0.5 text-xs font-semibold text-text-2">
                                {g.services.length} {g.services.length === 1 ? "servicio" : "servicios"}
                              </span>
                            ) : (
                              <ChevronDown className={cn("h-5 w-5 shrink-0 text-text-3 transition-transform", open && "rotate-180")} aria-hidden />
                            )}
                          </button>
                        </h3>
                        <div id={panel} hidden={!open}>
                          <ServiceRows services={g.services} fallbackHref={serviceFallback} whatsappBase={page.contact.whatsappHref} onBook={setBooking} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <>
                  {page.servicesByPopularity && (
                    <div className="flex items-center justify-between gap-3 py-5">
                      <h3 className="text-xl">Servicios más populares</h3>
                      <button
                        type="button"
                        onClick={() => setServicesOpen((v) => !v)}
                        aria-expanded={servicesOpen}
                        aria-controls="lista-servicios"
                        aria-label={servicesOpen ? "Ocultar los servicios" : "Mostrar los servicios"}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-full text-text-3 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <ChevronDown className={cn("h-5 w-5 transition-transform", servicesOpen && "rotate-180")} aria-hidden />
                      </button>
                    </div>
                  )}
                  <div id="lista-servicios" hidden={page.servicesByPopularity && !servicesOpen}>
                    <ServiceRows services={shownServices} fallbackHref={serviceFallback} whatsappBase={page.contact.whatsappHref} onBook={setBooking} />
                  </div>
                </>
              )}
            </section>
          )}

          {show.events && (
            <section id="reservas" aria-label="Eventos reservables" className="scroll-mt-20 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold">Agenda tu cita</h2>
                {page.items.length >= SEARCH_FROM && (
                  <label className="relative block w-full sm:w-64">
                    <span className="sr-only">Buscar un evento</span>
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-3" aria-hidden />
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Buscar un evento"
                      className="h-10 w-full rounded-md border bg-background pl-9 pr-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  </label>
                )}
              </div>
              {shown.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-text-3">Ningún evento coincide con «{query.trim()}».</p>
              ) : (
                <ul className="space-y-2">
                  {shown.map((it) => (
                    <li key={it.slug} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4 shadow-sm">
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 font-semibold">
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: it.color ?? "#64748b" }} aria-hidden />
                          <span className="truncate">{it.name}</span>
                        </p>
                        <p className="mt-0.5 text-xs text-text-3">
                          {it.durationMinutes} min · {it.modalityLabel}
                          {it.pricing.mode !== "free" && ` · ${PRICING_LABEL[it.pricing.mode]} ${money(it.pricing.priceCents, it.pricing.currency)}`}
                          {it.staffName && ` · con ${it.staffName}`}
                        </p>
                        {it.description && <p className="mt-1 line-clamp-2 text-sm text-text-2">{it.description}</p>}
                      </div>
                      <a
                        href={it.href}
                        onClick={(e) => openBooking(e, it.href, setBooking)}
                        className="inline-flex h-10 shrink-0 items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        Agendar
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>

        {hasSide && (
          <aside className="min-w-0 divide-y overflow-hidden rounded-xl border bg-card shadow-sm" aria-label="Información del negocio">
            {(show.location || show.about || show.team) && (
              <>
                {show.location && (
                  <section aria-label="Ubicación">
                    {/* El mapa arriba, sin título, con una tarjeta encima: logo, nombre, dirección y «cómo llegar». */}
                    <div className="relative h-60 bg-muted">
                      {page.mapEmbedUrl ? (
                        <iframe
                          src={page.mapEmbedUrl}
                          title={`Mapa de ${page.name}`}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          sandbox="allow-scripts allow-same-origin allow-popups"
                          className="h-full w-full border-0"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center text-text-3"><MapPin className="h-8 w-8" aria-hidden /></div>
                      )}
                      <div className="absolute inset-x-3 bottom-3 flex items-stretch overflow-hidden rounded-xl bg-background shadow-lg">
                        <div className="flex min-w-0 flex-1 items-center gap-3 p-3">
                          <Logo src={page.logoUrl} name={page.name} className="h-12 w-12 text-lg" />
                          <div className="min-w-0">
                            <p className="truncate font-bold leading-tight">{page.name}</p>
                            {page.addressText && <p className="mt-0.5 line-clamp-2 text-xs text-text-3">{page.addressText}</p>}
                          </div>
                        </div>
                        {page.mapHref && (
                          <a
                            href={page.mapHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Cómo llegar (abre el mapa)"
                            className="flex w-12 shrink-0 items-center justify-center border-l text-text-3 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <Navigation className="h-5 w-5" aria-hidden />
                          </a>
                        )}
                      </div>
                    </div>
                  </section>
                )}
                {show.about && (
                  <section className="p-5" aria-label="Quiénes somos">
                    <h2 className="text-sm font-bold uppercase tracking-wide text-text-2">Quiénes somos</h2>
                    <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-text-2">{page.aboutText}</p>
                  </section>
                )}
                {show.team && (
                  <section className="p-5" aria-label="Miembros del personal">
                    <h2 className="text-sm font-bold uppercase tracking-wide text-text-2">Miembros del personal</h2>
                    {/* Fila de retratos grandes con el nombre debajo; si no caben, se desliza hacia un lado. */}
                    <ul className="-mx-1 mt-3 flex gap-4 overflow-x-auto px-1 pb-2">
                      {page.team.map((m) => (
                        <li key={m.name} className="flex w-20 shrink-0 flex-col items-center gap-2 text-center">
                          {m.photoUrl ? (
                            <Photo src={m.photoUrl} className="h-20 w-20 rounded-full border object-cover" />
                          ) : (
                            <span aria-hidden className="flex h-20 w-20 items-center justify-center rounded-full border bg-secondary text-xl font-bold text-text-2">
                              {initialsOf(m.name)}
                            </span>
                          )}
                          <span className="w-full break-words text-xs font-semibold leading-tight">{m.name}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </>
            )}
            {show.hours && page.hours && (
              <Card title="Horario de apertura">
                <HoursBlock rows={page.hours} />
              </Card>
            )}
            {show.contact && (page.contact.whatsappHref || page.contact.phone || page.contact.email) && (
              <Card title="Contacto">
                <ul className="space-y-2">
                  {page.contact.whatsappHref && (
                    <li>
                      <a href={page.contact.whatsappHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 font-semibold underline underline-offset-2">
                        <MessageCircle className="h-4 w-4" aria-hidden /> Escribir por WhatsApp
                      </a>
                    </li>
                  )}
                  {page.contact.phoneHref && page.contact.phone && (
                    <li>
                      <a href={page.contact.phoneHref} className="inline-flex items-center gap-2 underline underline-offset-2">
                        <Phone className="h-4 w-4" aria-hidden /> {page.contact.phone}
                      </a>
                    </li>
                  )}
                  {page.contact.email && (
                    <li>
                      <a href={`mailto:${page.contact.email}`} className="inline-flex items-center gap-2 break-all underline underline-offset-2">
                        <Mail className="h-4 w-4 shrink-0" aria-hidden /> {page.contact.email}
                      </a>
                    </li>
                  )}
                </ul>
              </Card>
            )}
            {show.contact && page.contact.socials.length > 0 && (
              <Card title="Redes sociales">
                <ul className="flex flex-wrap gap-5">
                  {page.contact.socials.map((s) => (
                    <li key={s.key}>
                      <a href={s.url} target="_blank" rel="noopener noreferrer" className="group flex w-16 flex-col items-center gap-1.5 text-center text-xs text-text-3 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-secondary text-text-2 transition-all duration-150 group-hover:-translate-y-0.5 group-hover:bg-primary group-hover:text-primary-foreground group-hover:shadow-md group-focus-visible:bg-primary group-focus-visible:text-primary-foreground">
                          <SocialIcon network={s.key} className="h-6 w-6" />
                        </span>
                        {s.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {show.amenities && (
              <Card title="Comodidades">
                <ul className="space-y-2">
                  {page.amenities.map((a) => {
                    const Icon = iconForOption(a.key);
                    return (
                      <li key={a.label} className="flex items-start gap-2">
                        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-text-3" aria-hidden /> <span>{a.label}</span>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
            {show.health && (
              <Card title="Salud y seguridad">
                <ul className="space-y-2">
                  {page.health.map((h) => {
                    const Icon = iconForOption(h.key);
                    return (
                      <li key={h.label} className="flex items-start gap-2">
                        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-text-3" aria-hidden /> <span>{h.label}</span>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
            {show.reviews && page.reviews && (
              <Card title="Reseñas" id="resenas">
                <p className="flex items-center gap-2">
                  <Star className="h-5 w-5 fill-current" aria-hidden />
                  <span className="text-xl font-bold">{page.reviews.average.toLocaleString("es", { minimumFractionDigits: 1 })}</span>
                  <span className="text-text-3">
                    ({page.reviews.count} {page.reviews.count === 1 ? "reseña" : "reseñas"})
                  </span>
                </p>
                <dl className="mt-3 space-y-1">
                  {([5, 4, 3, 2, 1] as const).map((n) => (
                    <div key={n} className="flex items-center gap-2 text-xs">
                      <dt className="w-6 text-text-3">{n} ★</dt>
                      <dd className="h-2 flex-1 overflow-hidden rounded bg-secondary" aria-label={`${page.reviews!.distribution[n]} de ${page.reviews!.count}`}>
                        <span className="block h-full bg-foreground" style={{ width: `${(page.reviews!.distribution[n] / page.reviews!.count) * 100}%` }} />
                      </dd>
                      <dd className="w-6 text-right text-text-3">{page.reviews!.distribution[n]}</dd>
                    </div>
                  ))}
                </dl>
                {page.reviews.items.length > 0 && (
                  <ul className="mt-4 space-y-3 border-t pt-3">
                    {page.reviews.items.map((r, i) => (
                      <li key={`${r.author}-${i}`}>
                        <p className="text-xs font-semibold">
                          {r.author} · {"★".repeat(r.rating)}
                        </p>
                        <p className="mt-0.5 text-text-2">{r.text}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}
            {show.policies && (
              <Card title="Información adicional">
                <p className="whitespace-pre-line text-text-2">{page.policiesText}</p>
              </Card>
            )}
          </aside>
        )}
      </div>
      {lightbox !== null && <Lightbox images={page.gallery} start={lightbox} onClose={() => setLightbox(null)} />}
      {booking && <BookingDialog target={booking} pageName={page.name} onClose={() => setBooking(null)} />}
    </div>
  );
}
