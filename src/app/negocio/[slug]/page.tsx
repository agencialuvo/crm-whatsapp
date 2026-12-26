import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BusinessPageView } from "@/components/negocio-publico/business-page-view";
import { accentCssVariables } from "@/lib/branding";
import { buildJsonLd, absoluteUrl, jsonLdScript } from "@/lib/business-page-seo";
import { agendaEnabled } from "@/server/agenda/flag";
import { getPublicBusinessPage } from "@/server/business-page/page";

export const dynamic = "force-dynamic";

/** La dirección pública del sistema (para URLs absolutas de la imagen y el canónico); sin ella solo hay rutas relativas. */
function publicBase(): string | null {
  try {
    return process.env.APP_BASE_URL ? new URL(process.env.APP_BASE_URL).origin : null;
  } catch {
    return null;
  }
}

/**
 * SEO y compartir de la Página de negocio: título, descripción e imagen (los del negocio o, si no escribió nada, los de la
 * página), OpenGraph y Twitter. Una página pausada, inexistente o sin agenda no revela nada: sin índice y sin datos.
 */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  if (!agendaEnabled()) return {};
  const found = await getPublicBusinessPage(slug);
  if (!found.ok) return { robots: { index: false } };
  const { seo, page, organizationName } = found;
  const base = publicBase();
  const url = absoluteUrl(base, `/negocio/${page.slug}`);
  const image = absoluteUrl(base, seo.image);
  return {
    title: seo.title,
    description: seo.description ?? undefined,
    keywords: seo.keywords.length ? seo.keywords : undefined,
    // Vista previa grande en buscadores y sin tope de fragmento: más espacio en los resultados.
    robots: { index: true, follow: true, googleBot: { index: true, follow: true, "max-image-preview": "large", "max-snippet": -1, "max-video-preview": -1 } },
    ...(url ? { alternates: { canonical: url, languages: { "es-PE": url, "x-default": url } } } : {}),
    openGraph: {
      type: "website",
      title: seo.title,
      description: seo.description ?? undefined,
      siteName: organizationName,
      locale: "es_PE",
      ...(url ? { url } : {}),
      ...(image ? { images: [{ url: image, alt: page.name }] } : {}),
    },
    twitter: {
      card: image ? "summary_large_image" : "summary",
      title: seo.title,
      description: seo.description ?? undefined,
      ...(image ? { images: [image] } : {}),
    },
  };
}

/** Página de negocio pública: pausada, inexistente o sin agenda en el plan responden igual (404), sin decir por qué. */
export default async function NegocioPage({ params }: { params: Promise<{ slug: string }> }) {
  if (!agendaEnabled()) notFound();
  const { slug } = await params;
  const found = await getPublicBusinessPage(slug);
  if (!found.ok) notFound();
  const base = publicBase();
  const { page, seo } = found;
  // Datos estructurados solo con lo que la página muestra (un bloque oculto no sale aquí tampoco).
  const ld = buildJsonLd({
    name: page.name,
    url: absoluteUrl(base, `/negocio/${page.slug}`),
    seo: { ...seo, image: absoluteUrl(base, seo.image) },
    address: page.addressText,
    phone: page.contact.phone,
    sameAs: page.contact.socials.map((s) => s.url),
    reviews: page.reviews ? { average: page.reviews.average, count: page.reviews.count } : null,
    logo: absoluteUrl(base, page.logoUrl),
    images: page.gallery.map((g) => absoluteUrl(base, g)).filter((u): u is string => !!u),
    email: page.contact.email,
    bookingUrl: absoluteUrl(base, `/negocio/${page.slug}`),
    services: page.services.map((s) => ({ name: s.name, description: s.description })),
  });
  return (
    <>
      {/* El color de acento elegido en la cuenta (Marca): la página pública no tiene sesión, así que se inyecta aquí. */}
      <style dangerouslySetInnerHTML={{ __html: accentCssVariables(found.accent) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScript(ld) }} />
      <BusinessPageView page={page} />
    </>
  );
}
