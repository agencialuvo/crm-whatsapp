"use client";

import { useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { clampPercent } from "@/lib/percent";
import { Input } from "@/components/ui/input";
import { SearchSelect, type SearchSelectOption } from "@/components/ui/search-select";
import { Field, MoneyInput } from "@/components/negocio/fields";
import { birthdayDiscountedCents } from "@/lib/loyalty";
import { parseMoneyToCents } from "@/lib/money";
import { centsToInput, money, priceLabel } from "@/lib/salon/format";
import { OTHER_NOTE_MAX, PAYMENT_LABELS, PAYMENT_METHODS, type PaymentMethod } from "@/lib/salon/schemas";
import type { SaleOptionsDto } from "@/lib/salon/types";
import { cn } from "@/lib/utils";

/**
 * El carrito de una venta y sus campos, compartidos por «Registrar venta» (Caja)
 * y por «Nuevo cliente»: los dos piden lo mismo (servicios y ofertas, monto
 * cobrado y método de pago) y deben verse y comportarse igual.
 */

type CartLine = { key: number; value: string; price: string; note: string };

const NOTE_REQUIRED = "Escribe qué servicio u oferta es";

export type SaleCart = ReturnType<typeof useSaleCart>;

export function useSaleCart(
  options: SaleOptionsDto | null,
  currency: string,
  /** Se avisa con los ítems que quedan al AGREGAR uno (para ajustar quién atendió). */
  onAdd?: (values: string[]) => void,
  /** Al EDITAR una venta: sus ítems y su monto de partida, y los ítems que ya no están en el catálogo activo. */
  seed?: {
    lines: { value: string; price: string; note: string }[];
    amount: string;
    extra: { value: string; label: string; group: string; priceCents: number; variable?: boolean }[];
  },
  /**
   * Descuento de cumpleaños activo (%): el monto cobrado es la suma de los ítems menos ese porcentaje y no se
   * edita a mano. 0 = sin descuento (el monto sigue a la suma o a lo que se escriba).
   */
  discountPct = 0,
) {
  const [cart, setCart] = useState<CartLine[]>(() =>
    (seed?.lines ?? []).map((l, i) => ({ key: i, ...l })),
  );
  const nextKey = useRef(seed?.lines.length ?? 0);
  // El monto sigue a la suma del carrito hasta que se edita a mano (al editar una venta, parte del cobrado).
  const [amount, setAmount] = useState(seed?.amount ?? "");
  const [amountEdited, setAmountEdited] = useState(seed !== undefined);

  const priceOf = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of options?.services ?? []) map.set(`service:${s.id}`, s.priceCents);
    for (const c of options?.combos ?? []) map.set(`combo:${c.id}`, c.priceCents);
    for (const x of seed?.extra ?? []) if (!map.has(x.value)) map.set(x.value, x.priceCents);
    return map;
    // `seed` solo se usa al abrir: lo que importa para recalcular son las opciones.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options]);

  // Servicios de precio variable: su monto se escribe en la línea, como en «Otro» (pero sin detalle).
  const variableValues = useMemo(() => {
    const set = new Set<string>();
    for (const s of options?.services ?? []) if (s.priceMode === "variable") set.add(`service:${s.id}`);
    for (const x of seed?.extra ?? []) if (x.variable) set.add(x.value);
    return set;
    // `seed` solo se usa al abrir: lo que importa para recalcular son las opciones.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options]);
  const isVariable = (value: string): boolean => variableValues.has(value);

  const values = cart.map((l) => l.value);
  const lineCents = (l: { value: string; price: string }): number =>
    l.value === "other" || isVariable(l.value)
      ? (parseMoneyToCents(l.price) ?? 0)
      : (priceOf.get(l.value) ?? 0);
  const total = cart.reduce((a, l) => a + lineCents(l), 0);
  // Con el descuento de cumpleaños la base es SIEMPRE la suma de los ítems (nunca un monto ya rebajado ni uno
  // escrito a mano): se recalcula sola al agregar, quitar o cambiar el monto de una línea.
  const discounted = discountPct > 0;
  const discountedTotal = birthdayDiscountedCents(total, discountPct);
  const shownAmount = discounted
    ? cart.length > 0
      ? centsToInput(discountedTotal)
      : ""
    : amountEdited
      ? amount
      : cart.length > 0
        ? centsToInput(total)
        : "";

  const choices: SearchSelectOption[] = [
    ...(options?.services ?? []).map((x) => ({
      value: `service:${x.id}`,
      label: x.name,
      group: "Servicios",
      hint: priceLabel(x.priceMode, x.priceCents, currency),
    })),
    ...(options?.combos ?? []).map((x) => ({
      value: `combo:${x.id}`,
      label: x.name,
      group: "Ofertas",
      hint: money(x.priceCents, currency),
    })),
    { value: "other", label: "Otro (precio a criterio)", group: "Otros" },
  ];
  // Lo que la venta ya tenía y hoy no está activo sigue visible en su lista.
  for (const x of seed?.extra ?? []) {
    if (!choices.some((o) => o.value === x.value)) {
      choices.push({ value: x.value, label: x.label, group: x.group, hint: x.variable ? priceLabel("variable", 0, currency) : money(x.priceCents, currency) });
    }
  }

  return {
    cart,
    values,
    total,
    shownAmount,
    /** Con el descuento de cumpleaños el monto lo fija la suma: no hay edición a mano. */
    amountEdited: discounted ? false : amountEdited,
    discountPct,
    discountedTotal,
    choices,
    lineCents,
    isVariable,
    add(value: string) {
      if (!value) return;
      setCart((c) => [...c, { key: nextKey.current++, value, price: "", note: "" }]);
      onAdd?.([...values, value]);
    },
    remove(key: number) {
      setCart((c) => c.filter((l) => l.key !== key));
    },
    patch(key: number, change: Partial<Pick<CartLine, "price" | "note">>) {
      setCart((c) => c.map((x) => (x.key === key ? { ...x, ...change } : x)));
    },
    editAmount(v: string) {
      if (discounted) return;
      setAmount(v);
      setAmountEdited(true);
    },
    resetAmount() {
      setAmountEdited(false);
    },
    /** Los ítems en la forma que pide la API. */
    payload() {
      return cart.map((l) => {
        const [kind, id] = l.value.split(":") as ["service" | "combo" | "other", string | undefined];
        if (kind === "other") return { other: true, note: l.note, amountCents: parseMoneyToCents(l.price) ?? Number.NaN };
        return {
          serviceId: kind === "service" ? id : null,
          comboId: kind === "combo" ? id : null,
          // Precio variable: el monto de la línea (el servidor exige que sea mayor que cero).
          ...(variableValues.has(l.value) ? { amountCents: parseMoneyToCents(l.price) ?? Number.NaN } : {}),
        };
      });
    },
    /** El monto cobrado en centavos (`NaN` si está vacío o es inválido). */
    amountCents(): number {
      return parseMoneyToCents(shownAmount) ?? Number.NaN;
    },
  };
}

/** «Servicios y ofertas»: el buscador para agregar y la lista con su X. */
export function SaleItemsField({
  cart,
  currency,
  busy,
  error,
  idPrefix,
  allow,
}: {
  /** Acota lo que se ofrece al agregar (p. ej. solo los servicios del descuento de cumpleaños); lo ya agregado se conserva. */
  allow?: (value: string) => boolean;
  cart: SaleCart;
  currency: string;
  busy: boolean;
  error?: string;
  idPrefix: string;
}) {
  // El error de «Otro» sin detalle llega bajo `items`: marca las filas que lo dejaron vacío.
  const noteMissing = error === NOTE_REQUIRED;
  return (
    <Field
      label="Servicios y ofertas" required
      htmlFor={`${idPrefix}-item`}
      error={error}
      hint={
        cart.cart.length === 0
          ? "Busca y agrega uno o más servicios u ofertas."
          : "Puedes seguir agregando más al mismo ticket."
      }
    >
      <div className="space-y-2">
        <SearchSelect
          id={`${idPrefix}-item`}
          value=""
          onChange={cart.add}
          options={allow ? cart.choices.filter((o) => allow(o.value)) : cart.choices}
          placeholder={cart.cart.length > 0 ? "Agregar otro servicio u oferta…" : "Elige qué se vendió…"}
          searchPlaceholder="Buscar servicio u oferta…"
          disabled={busy}
          invalid={!!error}
        />
        {cart.cart.length > 0 && (
          <ul aria-label="Ítems de la venta" className="divide-y rounded-md border bg-subtle/50">
            {cart.cart.map((l) => {
              const choice = cart.choices.find((o) => o.value === l.value);
              const isOtherLine = l.value === "other";
              const variableLine = cart.isVariable(l.value);
              const label = isOtherLine ? "Otro" : (choice?.label ?? "—");
              return (
                <li key={l.key} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {label}
                    {choice?.group === "Ofertas" && (
                      <span className="ml-1.5 text-[11px] font-normal text-text-3">oferta</span>
                    )}
                  </span>
                  {isOtherLine || variableLine ? (
                    <div className="w-36 shrink-0">
                      <MoneyInput
                        id={`${idPrefix}-other-${l.key}`}
                        value={l.price}
                        onChange={(price) => cart.patch(l.key, { price })}
                        currency={currency}
                        disabled={busy}
                      />
                    </div>
                  ) : (
                    <span className="shrink-0 tabular-nums text-text-2">
                      {money(cart.lineCents(l), currency)}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => cart.remove(l.key)}
                    disabled={busy}
                    aria-label={`Quitar ${label} de la venta`}
                    className="shrink-0 rounded-sm p-1 text-text-3 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                  {isOtherLine && (
                    <Input
                      aria-label="Detalle del servicio u oferta «Otro»"
                      value={l.note}
                      onChange={(e) => cart.patch(l.key, { note: e.target.value })}
                      maxLength={OTHER_NOTE_MAX}
                      placeholder="Escribe qué servicio u oferta es..."
                      disabled={busy}
                      aria-invalid={noteMissing && !l.note.trim()}
                      className={`basis-full ${noteMissing && !l.note.trim() ? "border-danger" : ""}`}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Field>
  );
}

/** «Monto cobrado»: la suma de los ítems, editable a mano. */
export function SaleAmountField({
  cart,
  currency,
  busy,
  error,
  idPrefix,
}: {
  cart: SaleCart;
  currency: string;
  busy: boolean;
  error?: string;
  idPrefix: string;
}) {
  return (
    <Field
      label="Monto cobrado" required
      htmlFor={`${idPrefix}-amount`}
      error={error}
      hint={
        cart.discountPct > 0
          ? cart.cart.length > 0
            ? `Suma ${money(cart.total, currency)} − ${cart.discountPct}% de cumpleaños = ${money(cart.discountedTotal, currency)}`
            : `Se aplica el ${cart.discountPct}% de cumpleaños sobre la suma de los ítems.`
          : cart.amountEdited
            ? `Editado a mano; la suma de los ítems es ${money(cart.total, currency)}.`
            : "Suma de los ítems; puedes ajustarlo si hace falta."
      }
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <MoneyInput
            id={`${idPrefix}-amount`}
            value={cart.shownAmount}
            onChange={cart.editAmount}
            currency={currency}
            disabled={busy}
            invalid={!!error}
            readOnly={cart.discountPct > 0}
          />
        </div>
        {cart.amountEdited && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={cart.resetAmount}
            disabled={busy}
            className="mt-0.5 shrink-0"
          >
            Usar la suma
          </Button>
        )}
      </div>
    </Field>
  );
}

/** «Método de pago»: Efectivo, Yape / Plin, Tarjeta u Otro. */
export function PaymentMethodField({
  method,
  onChange,
  busy,
  error,
}: {
  method: PaymentMethod | "";
  onChange: (m: PaymentMethod) => void;
  busy: boolean;
  error?: string;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">
        Método de pago
        <span aria-hidden className="ml-0.5 font-semibold text-danger-text">
          *
        </span>
        <span className="sr-only"> (obligatorio)</span>
      </legend>
      <div role="radiogroup" aria-label="Método de pago" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {PAYMENT_METHODS.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={method === m}
            disabled={busy}
            onClick={() => onChange(m)}
            className={cn(
              "rounded-md border px-2 py-2 text-sm font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              method === m
                ? "border-brand bg-brand-tint text-brand-text"
                : "text-text-2 hover:bg-accent hover:text-foreground",
            )}
          >
            {PAYMENT_LABELS[m]}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-1.5 text-xs text-danger-text">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** «Comisión distinta para esta venta»: el porcentaje solo aparece si se marca; sin marcar rige la regla de siempre. */
export function CustomCommissionField({
  value,
  onChange,
  busy,
  error,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  busy: boolean;
  error?: string;
  id: string;
}) {
  const [open, setOpen] = useState(false);
  // Con un porcentaje ya puesto, la casilla viene marcada.
  const checked = open || value !== "";
  return (
    <div className="space-y-2">
      <label className="flex cursor-pointer items-start gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => {
            setOpen(e.target.checked);
            if (!e.target.checked) onChange("");
          }}
          disabled={busy}
          className="mt-0.5 h-4 w-4 accent-primary"
        />
        <span>Comisión distinta para esta venta (Opcional)</span>
      </label>
      {checked && (
        <Field label="Comisión de esta venta (%)" htmlFor={id} error={error} className="pl-6">
          <Input
            id={id}
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            step={1}
            value={value}
            onChange={(e) => {
              // Borrar el número no desmarca la casilla mientras se escribe otro.
              setOpen(true);
              onChange(clampPercent(e.target.value));
            }}
            disabled={busy}
            className="w-32"
          />
        </Field>
      )}
    </div>
  );
}
