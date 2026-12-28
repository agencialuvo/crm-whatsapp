import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { BULK_COLUMNS, parseClientRow } from "@/lib/salon/bulk";
import { csvCell } from "@/lib/salon/format";
import { buildSalesCsv, CSV_BOM, SALES_CSV_HEADER } from "@/lib/salon/sales-csv";
import type { SaleRowDto } from "@/lib/salon/types";
import { buildTemplate, readSheet } from "@/server/business/bulk-import";

/**
 * Verificación reproducible (sin cron): `npx vitest run tests/unit/auditoria-exportaciones.test.ts`.
 * Cubre el CSV de Caja (BOM, escape, zona horaria, totales, filtros) y el viaje de ida y vuelta de la
 * plantilla de Clientes (opcionales vacíos, tildes).
 */

const LIMA = "America/Lima";

function sale(p: Partial<SaleRowDto>): SaleRowDto {
  return {
    id: "sls_1",
    createdAt: "2026-12-31T03:15:00.000Z", // 30 dic, 10:15 p. m. en Lima
    customerName: "María Pérez",
    contactId: null,
    staffId: "stf_1",
    staffName: "Carlos Mendoza",
    itemKind: "service",
    itemName: "Corte clásico",
    items: [],
    paymentMethod: "efectivo",
    amountCents: 2500,
    staffCommissionCents: 1000,
    businessNetCents: 1500,
    bookingId: null,
    loyalty: { stamped: false, blocked: null },
    ...p,
  } as SaleRowDto;
}

const parseLines = (csv: string) => csv.replace(CSV_BOM, "").split("\r\n");

describe("CSV de Caja", () => {
  it("empieza con BOM UTF-8, usa \\r\\n y trae el encabezado de la tabla", () => {
    const csv = buildSalesCsv([sale({})], LIMA);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(Buffer.from(csv, "utf8").subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(parseLines(csv)[0]).toBe(SALES_CSV_HEADER.map(csvCell).join(","));
    expect(parseLines(csv)).toHaveLength(2);
  });

  it("sin ventas (rango vacío) exporta solo el encabezado", () => {
    expect(parseLines(buildSalesCsv([], LIMA))).toHaveLength(1);
  });

  it("la fecha y la hora salen en la zona del negocio (Lima), no en UTC", () => {
    const [, row] = parseLines(buildSalesCsv([sale({})], LIMA));
    const cells = row!.split(",");
    expect(cells[0]).toBe("2026-12-30");
    expect(cells[1]).toMatch(/^10:15/);
  });

  it("monto, comisión y ganancia antes de gastos con dos decimales y punto; ganancia = monto − comisión", () => {
    const [, row] = parseLines(buildSalesCsv([sale({ amountCents: 2550, staffCommissionCents: 1020, businessNetCents: 1530 })], LIMA));
    const cells = row!.split(",");
    expect(cells.slice(-3)).toEqual(["25.50", "10.20", "15.30"]);
    expect(25.5 - 10.2).toBeCloseTo(15.3, 2);
  });

  it("montos en 0 y negativos no se tocan como fórmulas", () => {
    const csv = buildSalesCsv([sale({ amountCents: 0, staffCommissionCents: 500, businessNetCents: -500 })], LIMA);
    const cells = parseLines(csv)[1]!.split(",");
    expect(cells.slice(-3)).toEqual(["0.00", "5.00", "-5.00"]);
    expect(csvCell(-12.5)).toBe("-12.5");
    expect(csvCell("-12.50")).toBe("-12.50");
  });

  it("escapa comas, comillas y saltos de línea, y neutraliza fórmulas en el texto", () => {
    const csv = buildSalesCsv(
      [sale({ customerName: '=HYPERLINK("http://x")', itemName: "Corte, barba\ny cejas", staffName: 'Ana "la Rápida"' })],
      LIMA
    );
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toContain('"Corte, barba\ny cejas"');
    expect(csv).toContain('"Ana ""la Rápida"""');
    for (const risky of ["+51 999", "@usuario", "-cmd", "=1+1"]) expect(csvCell(risky).replace(/^"/, "")).toMatch(/^'/);
  });

  it("conserva tildes, ñ y «Cliente de mostrador»", () => {
    const csv = buildSalesCsv([sale({ customerName: "Cliente de mostrador" }), sale({ customerName: "Ñandú Peña", itemName: "Diseño de cejas" })], LIMA);
    expect(csv).toContain("Cliente de mostrador");
    expect(csv).toContain("Ñandú Peña");
    expect(csv).toContain("Diseño de cejas");
  });

  it("exporta exactamente las filas que se le pasan (las filtradas) y los totales cuadran con la pantalla", () => {
    const todas = [sale({ id: "a", customerName: "Ana" }), sale({ id: "b", customerName: "Luis", amountCents: 4000, staffCommissionCents: 1600, businessNetCents: 2400 })];
    const visibles = todas.filter((r) => r.customerName.includes("Luis"));
    const csv = parseLines(buildSalesCsv(visibles, LIMA));
    expect(csv).toHaveLength(2);
    const sum = (k: "amountCents" | "staffCommissionCents" | "businessNetCents") => visibles.reduce((s, r) => s + r[k], 0);
    const cells = csv[1]!.split(",");
    expect(Number(cells[6]) * 100).toBe(sum("amountCents"));
    expect(Number(cells[7]) * 100).toBe(sum("staffCommissionCents"));
    expect(Number(cells[8]) * 100).toBe(sum("amountCents") - sum("staffCommissionCents"));
  });
});

describe("Clientes: plantilla ↔ pantalla ↔ importación (ida y vuelta)", () => {
  // Los campos del alta en pantalla (client-dialog): nombre, celular, cumpleaños (día y mes) y notas.
  const CAMPOS_PANTALLA = ["nombre", "celular", "cumple_dia", "cumple_mes", "notas"];

  it("la plantilla trae exactamente los campos de la pantalla, y ninguno es obligatorio por sí solo", async () => {
    expect(BULK_COLUMNS.clientes.map((c) => c.key)).toEqual(CAMPOS_PANTALLA);
    expect(BULK_COLUMNS.clientes.some((c) => c.required)).toBe(false);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildTemplate("clientes")) as unknown as ExcelJS.Buffer);
    expect((wb.worksheets[0]!.getRow(1).values as ExcelJS.CellValue[]).slice(1)).toEqual(CAMPOS_PANTALLA);
  });

  it("filas con opcionales vacíos y tildes sobreviven al archivo y a la validación", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Datos");
    ws.addRow(CAMPOS_PANTALLA);
    ws.addRow(["José Ángel Peña", "987 654 321", 15, 8, "Prefiere corte bajo, sin máquina"]);
    ws.addRow(["Ñandú Núñez", "", "", "", ""]); // solo nombre
    ws.addRow(["", "+51 955123456", "", "", ""]); // solo celular
    ws.addRow(["", "", "", "", ""]); // fila vacía: se ignora
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    const rows = await readSheet(buffer, "clientes");
    expect(rows.map((r) => r.row)).toEqual([2, 3, 4]);
    const parsed = rows.map((r) => parseClientRow(r.row, r.cells));
    expect(parsed.every((p) => p.ok)).toBe(true);
    const datos = parsed.map((p) => (p.ok ? p.data : null));
    expect(datos[0]).toEqual({ name: "José Ángel Peña", phone: "51987654321", birthdayDay: 15, birthdayMonth: 8, notes: "Prefiere corte bajo, sin máquina" });
    expect(datos[1]).toEqual({ name: "Ñandú Núñez", phone: null, birthdayDay: null, birthdayMonth: null, notes: null });
    expect(datos[2]).toEqual({ name: null, phone: "51955123456", birthdayDay: null, birthdayMonth: null, notes: null });
  });

  it("los errores traen fila y columna claras", () => {
    const r = parseClientRow(7, { nombre: "Ma1ia", celular: "123", cumple_dia: "31", cumple_mes: "2" });
    expect(!r.ok && r.errors.map((e) => `${e.row}:${e.column}`)).toEqual(expect.arrayContaining(["7:celular", "7:nombre"]));
    expect(!r.ok && r.errors.every((e) => e.message.length > 0)).toBe(true);
  });
});
