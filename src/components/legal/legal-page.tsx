import { isPlaceholder } from "@/lib/legal";

/** Un dato legal: si es un marcador pendiente, se resalta para que no pase inadvertido. */
export function LegalValue({ value }: { value: string }) {
  return isPlaceholder(value) ? (
    <mark className="rounded bg-amber-200 px-1 text-amber-950" data-testid="legal-placeholder">
      {value}
    </mark>
  ) : (
    <strong>{value}</strong>
  );
}

export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto min-h-dvh max-w-3xl space-y-4 p-6 text-sm leading-relaxed">
      <h1 className="text-2xl font-semibold">{title}</h1>
      {children}
    </main>
  );
}
