import { describe, expect, it } from "vitest";
import { renderVars } from "@/lib/automation";
import { endOfMonthISO, formatDateEs, parseDatePlus, resolveDateVar } from "@/lib/automation-dates";
import { templateVariableGaps } from "@/lib/automation-reach";
import { sampleRender } from "@/server/automation/readiness";

describe("variables de fecha dinámicas", () => {
  const dates = { today: "2026-12-09" };

  it("{{hoy}}, {{fin_de_mes}} y {{fecha_mas_N}} en español, con el «hoy» del negocio", () => {
    expect(renderVars("{{hoy}}", { name: null, dates })).toBe("9 de diciembre");
    expect(renderVars("hasta el {{fin_de_mes}}", { name: null, dates })).toBe("hasta el 31 de diciembre");
    expect(renderVars("{{fecha_mas_7}}", { name: null, dates })).toBe("16 de diciembre");
    expect(renderVars("{{ Fecha_Mas_0 }}", { name: null, dates })).toBe("9 de diciembre");
  });

  it("un plazo que cruza el año agrega el año; dentro del año no", () => {
    expect(renderVars("{{fecha_mas_30}}", { name: null, dates })).toBe("8 de enero de 2027");
    expect(renderVars("{{fecha_mas_5}}", { name: null, dates })).toBe("14 de diciembre");
  });

  it("fin de mes respeta febrero (bisiesto o no) y meses de 30 días", () => {
    expect(endOfMonthISO("2026-02-10")).toBe("2026-02-28");
    expect(endOfMonthISO("2028-02-10")).toBe("2028-02-29");
    expect(endOfMonthISO("2026-04-01")).toBe("2026-04-30");
    expect(renderVars("{{fin_de_mes}}", { name: null, dates: { today: "2028-02-29" } })).toBe("29 de febrero");
  });

  it("sumar días cruza el fin de mes y el 29 de febrero", () => {
    expect(renderVars("{{fecha_mas_3}}", { name: null, dates: { today: "2026-01-30" } })).toBe("2 de febrero");
    expect(renderVars("{{fecha_mas_1}}", { name: null, dates: { today: "2028-02-28" } })).toBe("29 de febrero");
    expect(renderVars("{{fecha_mas_1}}", { name: null, dates: { today: "2026-02-28" } })).toBe("1 de marzo");
  });

  it("sin «hoy» (quien llama no lo conoce) salen vacías, nunca rotas ni «undefined»", () => {
    expect(renderVars("a{{hoy}}b", { name: null })).toBe("ab");
    expect(renderVars("a{{fecha_mas_3}}b", { name: null, dates: null })).toBe("ab");
    expect(resolveDateVar("hoy", { today: "no-es-fecha" })).toBe("");
    expect(resolveDateVar("hoy", { today: "2026-02-31" })).toBe("");
  });

  it("N inválido o excesivo no es una variable de fecha: queda literal", () => {
    expect(parseDatePlus("fecha_mas_3651")).toBeNull();
    expect(parseDatePlus("fecha_mas_")).toBeNull();
    expect(parseDatePlus("fecha_mas_-2")).toBeNull();
    expect(renderVars("{{fecha_mas_99999}}", { name: null, dates })).toBe("{{fecha_mas_99999}}");
    expect(resolveDateVar("nombre", dates)).toBeNull();
  });

  it("{{cierre_mes}}: el del rescate de cumpleaños manda; fuera de él, el fin del mes en curso", () => {
    const birthday = { benefit: "x", monthEnd: "30 de noviembre", daysLeft: 3, birthday: null, birthdayPassed: null };
    expect(renderVars("{{cierre_mes}}", { name: null, birthday, dates })).toBe("30 de noviembre");
    expect(renderVars("{{cierre_mes}}", { name: null, dates })).toBe("31 de diciembre");
    expect(renderVars("{{cierre_mes}}", { name: null })).toBe("");
  });

  it("un valor insertado no se vuelve a interpretar (una sola pasada)", () => {
    expect(renderVars("{{nombre}}", { name: "{{hoy}}", dates })).toBe("{{hoy}}");
  });

  it("zona horaria: el «hoy» ya viene calculado por el negocio, así que el mismo instante da días distintos", () => {
    // El motor pasa `todayInTz(now, zona)`; aquí se prueba solo que la fecha sigue a ese «hoy».
    expect(renderVars("{{hoy}}", { name: null, dates: { today: "2026-12-31" } })).toBe("31 de diciembre");
    expect(renderVars("{{hoy}}", { name: null, dates: { today: "2027-01-01" } })).toBe("1 de enero");
  });

  it("formatDateEs", () => {
    expect(formatDateEs("2026-03-05", "2026-12-09")).toBe("5 de marzo");
    expect(formatDateEs("2027-03-05", "2026-12-09")).toBe("5 de marzo de 2027");
    expect(formatDateEs("basura", "2026-12-09")).toBe("");
  });
});

describe("sampleRender (listo para encender)", () => {
  const today = "2026-12-09";
  const gaps = (trigger: string, ...values: string[]) =>
    templateVariableGaps(values.length, values, sampleRender(trigger, today));

  it("un flujo manual de recompra ya no bloquea {{dias_sin_venir}}, {{ciclo}} y {{ultima_visita}}", () => {
    expect(gaps("manual", "{{nombre}}", "{{dias_sin_venir}}", "{{ciclo}}", "{{ultima_visita}}")).toEqual([]);
  });

  it("las variables de recompra siguen vacías en un disparador que no las conoce", () => {
    expect(gaps("sale_completed", "{{dias_sin_venir}}")).toEqual([{ position: 1, source: "{{dias_sin_venir}}" }]);
  });

  it("las fechas dinámicas valen con cualquier disparador", () => {
    for (const t of ["birthday", "tag_added", "sale_completed", "loyalty_stamp_earned", "manual"]) {
      expect(gaps(t, "{{hoy}}", "{{fin_de_mes}}", "{{fecha_mas_7}}", "{{cierre_mes}}")).toEqual([]);
    }
  });

  it("{{vars.x}} se da por buena y un valor vacío se sigue detectando", () => {
    expect(gaps("manual", "{{vars.plazo}}")).toEqual([]);
    expect(gaps("tag_added", "{{premio}}")).toEqual([{ position: 1, source: "{{premio}}" }]);
  });
});
