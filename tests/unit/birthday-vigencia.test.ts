import { describe, expect, it } from "vitest";
import {
  BIRTHDAY_TARGET_KEY,
  BIRTHDAY_VALID_UNTIL_KEY,
  birthdayTargetDate,
  parseTriggerConfig,
  readBirthdayTarget,
  readBirthdayValidUntil,
  renderVars,
} from "@/lib/automation";
import { birthdayBenefitReference, birthdayValidUntilISO } from "@/lib/automation-dates";
import { TRIGGER_CONFIG_SCHEMAS } from "@/lib/automation-schemas";
import { sampleRender } from "@/server/automation/readiness";

const render = (text: string, until: string | null, today: string) =>
  renderVars(text, { name: "Ana", birthdayValidUntil: until, dates: { today } });

describe("{{vigencia}}: cierre del mes del CUMPLEAÑOS", () => {
  it("avisar el 30 de dic. a quien cumple el 1 de ene. da el fin de ENERO (con año), no el de diciembre", () => {
    const target = birthdayTargetDate("2026-12-30", -2); // 2027-01-01
    expect(target).toBe("2027-01-01");
    const until = birthdayValidUntilISO(target);
    expect(until).toBe("2027-01-31");
    expect(render("hasta el {{vigencia}}", until, "2026-12-30")).toBe("hasta el 31 de enero de 2027");
    expect(render("{{vigencia_iso}}", until, "2026-12-30")).toBe("2027-01-31");
    // Lo que daba antes {{cierre_mes}} en este flujo: el fin del mes de ENVÍO.
    expect(renderVars("{{cierre_mes}}", { name: "Ana", dates: { today: "2026-12-30" } })).toBe("31 de diciembre");
  });

  it("mismo mes y año: sin año en el texto", () => {
    expect(render("{{vigencia}}", birthdayValidUntilISO("2026-12-10"), "2026-12-08")).toBe("31 de diciembre");
  });

  it("febrero: 28 o 29 según el año del cumpleaños", () => {
    expect(birthdayValidUntilISO("2027-02-01")).toBe("2027-02-28");
    expect(birthdayValidUntilISO("2028-02-10")).toBe("2028-02-29");
    // Aviso el 30 de enero de un año no bisiesto, cumpleaños el 1 de febrero.
    expect(birthdayValidUntilISO(birthdayTargetDate("2027-01-30", -2))).toBe("2027-02-28");
  });

  it("sin la fecha en la ejecución sale vacía (no inventa el mes de envío)", () => {
    expect(render("[{{vigencia}}][{{vigencia_iso}}]", null, "2026-12-30")).toBe("[][]");
  });

  it("un rescate (sin fecha ISO) usa su cierre ya escrito para {{vigencia}}", () => {
    const out = renderVars("{{vigencia}}|{{vigencia_iso}}", {
      name: "Ana",
      birthday: { benefit: "20%", monthEnd: "30 de noviembre", daysLeft: 3, birthday: null, birthdayPassed: null },
      dates: { today: "2026-11-27" },
    });
    expect(out).toBe("30 de noviembre|");
  });
});

describe("margen opcional (desde el día N, +M días)", () => {
  const grace = { graceFromDay: 25, graceDays: 7 };

  it("apagado por defecto: nunca alarga", () => {
    expect(birthdayValidUntilISO("2026-12-28")).toBe("2026-12-31");
    expect(birthdayValidUntilISO("2026-12-28", {})).toBe("2026-12-31");
  });

  it("encendido: desde el día N se suma, antes no", () => {
    expect(birthdayValidUntilISO("2026-12-24", grace)).toBe("2026-12-31");
    expect(birthdayValidUntilISO("2026-12-25", grace)).toBe("2027-01-07");
    expect(birthdayValidUntilISO("2026-12-31", grace)).toBe("2027-01-07");
    expect(render("{{vigencia}}", birthdayValidUntilISO("2026-12-27", grace), "2026-12-25")).toBe("7 de enero de 2027");
  });

  it("cruza meses cortos y bisiestos", () => {
    expect(birthdayValidUntilISO("2027-02-26", grace)).toBe("2027-03-07");
    expect(birthdayValidUntilISO("2028-02-26", grace)).toBe("2028-03-07");
    expect(birthdayValidUntilISO("2026-04-30", grace)).toBe("2026-05-07");
  });

  it("con uno solo de los dos números no vale (apagado)", () => {
    expect(birthdayValidUntilISO("2026-12-28", { graceFromDay: 25 })).toBe("2026-12-31");
    expect(birthdayValidUntilISO("2026-12-28", { graceDays: 7 })).toBe("2026-12-31");
    expect(birthdayValidUntilISO("2026-12-28", { graceFromDay: 25, graceDays: 0 })).toBe("2026-12-31");
  });

  it("una fecha inválida da null", () => {
    expect(birthdayValidUntilISO("2026-02-31", grace)).toBeNull();
    expect(birthdayValidUntilISO("hola")).toBeNull();
  });
});

describe("configuración del disparador y contexto de la ejecución", () => {
  it("el esquema acepta el margen y rechaza valores fuera de rango", () => {
    const ok = TRIGGER_CONFIG_SCHEMAS.birthday.safeParse({ hour: 10, daysOffset: -2, graceFromDay: 25, graceDays: 7 });
    expect(ok.success).toBe(true);
    expect(TRIGGER_CONFIG_SCHEMAS.birthday.safeParse({ graceFromDay: 0 }).success).toBe(false);
    expect(TRIGGER_CONFIG_SCHEMAS.birthday.safeParse({ graceDays: 31 }).success).toBe(false);
    expect(parseTriggerConfig({ hour: 10, daysOffset: -2, graceFromDay: 25, graceDays: 7 })).toMatchObject({ graceFromDay: 25, graceDays: 7 });
  });

  it("lee del contexto solo fechas ISO válidas", () => {
    expect(readBirthdayValidUntil({ [BIRTHDAY_VALID_UNTIL_KEY]: "2027-01-31" })).toBe("2027-01-31");
    expect(readBirthdayValidUntil({ [BIRTHDAY_VALID_UNTIL_KEY]: "31/01/2027" })).toBeNull();
    expect(readBirthdayValidUntil({})).toBeNull();
    expect(readBirthdayTarget({ [BIRTHDAY_TARGET_KEY]: "2027-01-01" })).toBe("2027-01-01");
    expect(readBirthdayTarget({ [BIRTHDAY_TARGET_KEY]: 5 })).toBeNull();
  });

  it("«listo para encender»: con disparador de cumpleaños {{vigencia}} tiene valor de muestra; con otro, queda vacía", () => {
    expect(sampleRender("birthday", "2026-12-10")("{{vigencia}}")).toBe("31 de diciembre");
    expect(sampleRender("tag_added", "2026-12-10")("{{vigencia}}")).toBe("");
  });
});

describe("«ya aprovechó el descuento de cumpleaños» en el cambio de mes/año", () => {
  it("un saludo del 30 de dic. para el cumpleaños del 1 de ene. mira ENERO de 2027, no diciembre de 2026", () => {
    expect(birthdayBenefitReference("2026-12-30", "2027-01-01")).toEqual({ month: "2027-01", year: 2027 });
  });
  it("sin cumpleaños en la ejecución (flujo que no es saludo) sigue mirando hoy", () => {
    expect(birthdayBenefitReference("2026-12-30")).toEqual({ month: "2026-12", year: 2026 });
    expect(birthdayBenefitReference("2026-12-30", "basura")).toEqual({ month: "2026-12", year: 2026 });
  });
});
