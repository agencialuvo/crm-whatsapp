import { describe, expect, it } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderVars, VAR_KEY_PATTERN } from "@/lib/automation";
import {
  SYSTEM_VARIABLES,
  ancestorIds,
  customVarsFrom,
  insertAtCursor,
  referencedVarKeys,
  slugifyVarKey,
  stepsBefore,
  systemVariablesFor,
  undefinedVarRefs,
} from "@/lib/automation-variables";
import { UndefinedVarsNotice, VariableMenuList } from "@/components/automatizaciones/variable-picker";

describe("catálogo de variables del sistema", () => {
  it("todas las que ofrece el selector las reconoce el motor (ninguna se queda literal)", () => {
    for (const v of SYSTEM_VARIABLES) {
      const out = renderVars(`x${v.token}x`, { name: null });
      expect(out, v.token).not.toContain("{{");
    }
  });

  it("{{name}} sigue siendo un alias silencioso de {{nombre}}, pero el catálogo solo muestra {{nombre}}", () => {
    expect(renderVars("Hola {{name}} y {{nombre}}", { name: "Ana" })).toBe("Hola Ana y Ana");
    expect(SYSTEM_VARIABLES.some((v) => v.token === "{{name}}")).toBe(false);
    expect(SYSTEM_VARIABLES.some((v) => v.token === "{{nombre}}")).toBe(true);
  });

  it("el nombre y las fechas valen con CUALQUIER disparador", () => {
    for (const t of ["manual", "birthday", "tag_added", "ad_referral", "booking_created", "loyalty_stamp_earned"]) {
      const tokens = systemVariablesFor(t).flatMap((g) => g.items.map((i) => i.token));
      expect(tokens, t).toContain("{{nombre}}");
      expect(tokens, t).toEqual(expect.arrayContaining(["{{hoy}}", "{{fin_de_mes}}", "{{fecha_mas_7}}", "{{fecha_mas_7_iso}}"]));
    }
  });

  it("cada disparador ve solo lo que le llena: la cita con citas, el premio con fidelidad, el monto con ventas", () => {
    const de = (t: string) => systemVariablesFor(t).flatMap((g) => g.items.map((i) => i.token));
    expect(de("booking_reminder")).toEqual(expect.arrayContaining(["{{fecha}}", "{{hora}}", "{{servicio}}"]));
    expect(de("tag_added")).not.toContain("{{fecha}}");
    expect(de("loyalty_reward_unlocked")).toEqual(expect.arrayContaining(["{{premio}}", "{{descuento}}", "{{sellos}}"]));
    expect(de("booking_created")).not.toContain("{{premio}}");
    expect(de("sale_completed")).toContain("{{monto}}");
    expect(de("sale_completed")).toContain("{{servicio}}");
    expect(de("manual")).toEqual(expect.arrayContaining(["{{dias_sin_venir}}", "{{beneficio}}"]));
    expect(de("ad_referral")).toContain("{{servicio}}");
    expect(de("ad_referral")).not.toContain("{{hora}}");
  });

  it("los grupos salen en español, en orden y sin grupos vacíos", () => {
    const g = systemVariablesFor("tag_added");
    expect(g.map((x) => x.label)).toEqual(["Contacto", "Fechas", "Cumpleaños y cierre de mes"]);
    expect(g.every((x) => x.items.length > 0)).toBe(true);
  });

  it("nunca repite una variable", () => {
    const tokens = SYSTEM_VARIABLES.map((v) => v.token);
    expect(new Set(tokens).size).toBe(tokens.length);
  });
});

describe("variables propias de los pasos anteriores", () => {
  const sv = (id: string, key: string, name?: string) => ({ id, stepType: "set_var", config: { key, value: "x", ...(name ? { name } : {}) } });

  it("usa la etiqueta legible (name) y arma {{vars.clave}}; sin etiqueta, la clave", () => {
    expect(customVarsFrom([sv("a", "plan_contratado", "Plan contratado"), sv("b", "puntos")])).toEqual([
      { key: "plan_contratado", label: "Plan contratado", token: "{{vars.plan_contratado}}" },
      { key: "puntos", label: "puntos", token: "{{vars.puntos}}" },
    ]);
  });

  it("ignora lo que no es set_var y las claves que el servidor no guardaría", () => {
    expect(
      customVarsFrom([
        { id: "m", stepType: "send_whatsapp", config: { key: "no", content: "hola" } },
        sv("x", "Plan Pro"),
        sv("y", "9mal"),
        { id: "z", stepType: "set_var", config: null },
        sv("ok", "ok"),
      ]).map((v) => v.key)
    ).toEqual(["ok"]);
  });

  it("si dos pasos fijan la misma clave queda UNA, con la etiqueta del último", () => {
    const r = customVarsFrom([sv("a", "plan", "Plan viejo"), sv("b", "otra"), sv("c", "plan", "Plan nuevo")]);
    expect(r.map((v) => v.key)).toEqual(["otra", "plan"]);
    expect(r.find((v) => v.key === "plan")?.label).toBe("Plan nuevo");
  });

  it("Modo Simple: solo cuentan los pasos ANTERIORES al actual; un paso nuevo ve todos", () => {
    const ordered = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(stepsBefore(ordered, "b").map((s) => s.id)).toEqual(["a"]);
    expect(stepsBefore(ordered, "a")).toEqual([]);
    expect(stepsBefore(ordered, null).map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(stepsBefore(ordered, "desconocido").map((s) => s.id)).toEqual(["a", "b", "c"]);
  });

  it("Lienzo: solo los bloques desde los que se llega (ramas hermanas y siguientes no cuentan) y aguanta ciclos", () => {
    const edges = [
      { source: "t", target: "a" },
      { source: "a", target: "b" },
      { source: "a", target: "c" }, // rama hermana de b
      { source: "b", target: "d" },
      { source: "d", target: "a" }, // ciclo
    ];
    expect([...ancestorIds(edges, "d")].sort()).toEqual(["a", "b", "t"]);
    expect([...ancestorIds(edges, "c")].sort()).toEqual(["a", "b", "d", "t"]); // por el ciclo a→b→d→a
    expect(ancestorIds([{ source: "t", target: "a" }], "t").size).toBe(0);
  });
});

describe("slugifyVarKey", () => {
  it("convierte una etiqueta en español en una clave válida", () => {
    expect(slugifyVarKey("Plan contratado")).toBe("plan_contratado");
    expect(slugifyVarKey("  Días de prueba (extra)  ")).toBe("dias_de_prueba_extra");
    expect(slugifyVarKey("Año nuevo")).toBe("ano_nuevo");
    expect(slugifyVarKey("Puntos--extra!!")).toBe("puntos_extra");
  });

  it("empieza con letra, cabe en 32 y no deja _ al final", () => {
    expect(slugifyVarKey("2024 promo")).toBe("v_2024_promo");
    const largo = slugifyVarKey("Una etiqueta muchísimo más larga de lo permitido por la clave");
    expect(largo.length).toBeLessThanOrEqual(32);
    expect(largo.endsWith("_")).toBe(false);
    expect(VAR_KEY_PATTERN.test(largo)).toBe(true);
  });

  it("sin letras ni números no inventa nada", () => {
    expect(slugifyVarKey("")).toBe("");
    expect(slugifyVarKey("¡¿?!")).toBe("");
  });

  it("todo lo que genera pasa el patrón del servidor", () => {
    for (const l of ["Plan", "Nivel VIP", "ñandú", "x", "A1", "Mi variable 2"]) expect(VAR_KEY_PATTERN.test(slugifyVarKey(l)), l).toBe(true);
  });
});

describe("insertAtCursor", () => {
  it("inserta en el cursor y deja el cursor después de la variable", () => {
    expect(insertAtCursor("Hola , bienvenida", 5, 5, "{{nombre}}")).toEqual({ value: "Hola {{nombre}}, bienvenida", caret: 15, inserted: true });
  });

  it("reemplaza la selección", () => {
    expect(insertAtCursor("Hola NOMBRE", 5, 11, "{{nombre}}").value).toBe("Hola {{nombre}}");
  });

  it("sin cursor válido (fuera de rango) inserta al borde sin romperse", () => {
    expect(insertAtCursor("ab", 99, 99, "{{x}}").value).toBe("ab{{x}}");
    expect(insertAtCursor("ab", -5, -5, "{{x}}").value).toBe("{{x}}ab");
  });

  it("no corta una variable a la mitad: si no cabe en el límite, no cambia nada", () => {
    expect(insertAtCursor("12345", 5, 5, "{{nombre}}", 10)).toEqual({ value: "12345", caret: 5, inserted: false });
    expect(insertAtCursor("12345", 5, 5, "{{a}}", 10).inserted).toBe(true);
  });
});

describe("variables propias sin definir (aviso no bloqueante)", () => {
  it("lee las {{vars.x}} del texto en minúsculas y sin repetir", () => {
    expect(referencedVarKeys("Hola {{vars.Plan}} y {{ vars.plan }} y {{vars.otra}} y {{nombre}}")).toEqual(["plan", "otra"]);
  });

  it("avisa solo de las que ningún paso anterior fija", () => {
    const known = new Set(["plan"]);
    expect(undefinedVarRefs(["{{vars.plan}} {{vars.puntos}}", "{{vars.puntos}} {{vars.zeta}}"], known)).toEqual(["puntos", "zeta"]);
    expect(undefinedVarRefs(["{{vars.plan}}", "sin variables"], known)).toEqual([]);
  });

  it("el aviso se pinta (y es solo un aviso) cuando falta; si todo está definido no pinta nada", () => {
    const html = renderToStaticMarkup(h(UndefinedVarsNotice, { texts: ["{{vars.puntos}}"], known: new Set<string>() }));
    expect(html).toContain("{{vars.puntos}}");
    expect(html).toContain("Código");
    expect(html).toContain('role="status"');
    expect(renderToStaticMarkup(h(UndefinedVarsNotice, { texts: ["{{vars.plan}}"], known: new Set(["plan"]) }))).toBe("");
  });
});

describe("menú «Insertar variable»", () => {
  it("agrupa en español y pone «Mis variables» primero cuando hay", () => {
    const html = renderToStaticMarkup(
      h(VariableMenuList, {
        groups: systemVariablesFor("booking_created"),
        custom: [{ key: "plan", label: "Plan contratado", token: "{{vars.plan}}" }],
        onPick: () => undefined,
      })
    );
    expect(html.indexOf("Mis variables")).toBeLessThan(html.indexOf("Contacto"));
    for (const t of ["Plan contratado", "{{vars.plan}}", "Contacto", "Cita y servicio", "Fechas", "{{nombre}}", "{{hoy}}", "{{fin_de_mes}}", "{{fecha_mas_7}}"]) {
      expect(html, t).toContain(t);
    }
    expect(html).not.toContain("{{name}}");
    expect(html).not.toContain("Fidelidad");
  });

  it("sin variables propias no pinta «Mis variables»", () => {
    const html = renderToStaticMarkup(h(VariableMenuList, { groups: systemVariablesFor("manual"), custom: [], onPick: () => undefined }));
    expect(html).not.toContain("Mis variables");
    expect(html).toContain("Recompra");
  });
});
