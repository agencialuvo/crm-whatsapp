import { csvCell } from "@/lib/salon/format";
import { PAYMENT_LABELS } from "@/lib/salon/schemas";
import type { SaleRowDto } from "@/lib/salon/types";
import { dayIsoInTz, format12h } from "@/lib/time/slots";

/**
 * Exportar CSV de Caja. Una fila por venta (nunca se mezclan con resúmenes por método de pago) y las MISMAS
 * columnas de la tabla de pantalla, con la fecha separada en `Fecha` (AAAA-MM-DD, zona del negocio: Excel la
 * reconoce y ordena) y `Hora` (12 h, como en todo el sistema). Los montos van con punto decimal y dos decimales.
 * «Ganancia antes de gastos» es monto − comisión por venta; el gasto del negocio no se reparte por venta.
 */

export const SALES_CSV_HEADER = [
  "Fecha",
  "Hora",
  "Cliente",
  "Servicio u oferta",
  "Profesional",
  "Pago",
  "Monto",
  "Comisión",
  "Ganancia antes de gastos",
] as const;

/** Marca de orden de bytes UTF-8: sin ella Excel lee los acentos como símbolos raros. */
export const CSV_BOM = "\uFEFF";

function amount(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** El CSV completo (con BOM y `\r\n`) de las ventas que se ven en pantalla. Sin ventas: solo el encabezado. */
export function buildSalesCsv(rows: readonly SaleRowDto[], timezone: string): string {
  const lines = rows.map((r) => {
    const at = new Date(r.createdAt);
    const valid = !Number.isNaN(at.getTime());
    return [
      valid ? dayIsoInTz(at, timezone) : "",
      valid ? format12h(at, timezone) : "",
      r.customerName,
      r.itemName,
      r.staffName,
      PAYMENT_LABELS[r.paymentMethod],
      amount(r.amountCents),
      amount(r.staffCommissionCents),
      amount(r.businessNetCents),
    ]
      .map(csvCell)
      .join(",");
  });
  return CSV_BOM + [SALES_CSV_HEADER.map(csvCell).join(","), ...lines].join("\r\n");
}
