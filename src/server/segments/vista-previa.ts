import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { ignoreKeysOfContact } from "@/lib/ignored-number";
import {
  coincideConVer,
  evaluarAlcance,
  resumirAlcance,
  type Alcance,
  type ContactoAlcance,
} from "@/lib/segments/alcance";
import {
  MOTIVOS,
  origenEfectivo,
  type ContactoVistaDto,
  type Filtros,
  type OpcionesSegmentosDto,
  type VistaPreviaDto,
  type VistaPreviaInput,
} from "@/lib/segments/filtros";
import { ignoredKeySet } from "@/server/ai/ignored";
import { UNACCENT_FROM, UNACCENT_TO } from "@/server/search-sql";

/**
 * Segmentos (Paso 1) — la vista previa, SOLO LECTURA. No escribe ninguna tabla, no encola nada y no habla con Meta.
 *
 * Forma de la consulta, pensada para no cargar bases enormes:
 *  1. UNA consulta liviana trae solo las columnas que hacen falta para decidir (hasta `LIMITE_ANALISIS` contactos);
 *     todos los filtros de negocio se resuelven en SQL con `EXISTS`, nunca cargando citas o ventas a memoria.
 *  2. La alcanzabilidad (ignorado, baja, pruebas, ventana de 24 h, repetidos) se evalúa en memoria con reglas puras
 *     (`lib/segments/alcance.ts`) sobre ese conjunto liviano.
 *  3. Solo para la página que se muestra (≤100) se leen los datos de detalle (anuncio, cita, compra, interés).
 *
 * Todo pasa por `scoped()`; las subconsultas llevan `organization_id` a mano porque `scoped()` solo envuelve la tabla base.
 */

/** Tope de contactos que se analizan en una vista previa. Pasado esto, los números son parciales y se avisa. */
export const LIMITE_ANALISIS = 20_000;
/** Tope de contactos de baja leídos para reconocer su otra identidad. */
const LIMITE_BAJAS = 20_000;

/** Referencias a la tabla base escritas a mano: dentro de una subconsulta Drizzle no las califica de forma fiable. */
const C_ID = sql.raw('"contact"."id"');
const C_CREADO = sql.raw('"contact"."created_at"');
const ESTADOS_AGENDADOS = sql.raw("('agendada','realizada','no_show','pendiente_pago')");

/* ─── Filtros → SQL ─── */

/** ¿Existe una cita real (no bloqueo, no prueba) del contacto que cumpla `condicion`? Alias de la cita: `b`. */
function citaDelContacto(org: string, condicion?: SQL): SQL {
  return sql`exists (select 1 from booking b where b.organization_id = ${org} and b.contact_id = ${C_ID} and b.kind = 'session' and b.is_test = false${condicion ? sql` and ${condicion}` : sql``})`;
}

/** Pagó en Caja: tiene una venta ligada a su contacto. Las ventas de mostrador sin contacto no llegan aquí. */
function conVenta(org: string): SQL {
  return sql`exists (select 1 from service_sale s where s.organization_id = ${org} and s.contact_id = ${C_ID})`;
}

/** «Ya es cliente»: pagó en Caja o tiene una cita realizada. */
export function esClienteSql(org: string): SQL {
  return sql`(${conVenta(org)} or ${citaDelContacto(org, sql`b.status = 'realizada'`)})`;
}

/** «Ya agendó»: cualquier cita agendada, realizada, no-show o pendiente de pago (las canceladas no cuentan). */
export function yaAgendoSql(org: string): SQL {
  return citaDelContacto(org, sql`b.status in ${ESTADOS_AGENDADOS}`);
}

/** Vino de un anuncio (de una conversación real), opcionalmente de uno o de una campaña concreta. */
function vinoDeAnuncio(org: string, extra?: SQL): SQL {
  return sql`exists (select 1 from ad_attribution a join conversation cvx on cvx.id = a.conversation_id where a.organization_id = ${org} and a.contact_id = ${C_ID} and cvx.is_test = false${extra ? sql` and ${extra}` : sql``})`;
}

/** Un nombre más corto casi siempre es una palabra común («Corte»): no sirve para reconocer una pregunta por ese servicio. */
export const MIN_CARACTERES_NOMBRE = 4;

/**
 * Interés por lo que ESCRIBIÓ: algún mensaje ENTRANTE de su chat real nombra el servicio u oferta (el saludo
 * prellenado de un anuncio, «¿cuánto cuesta el Combo Fresh?»). Mismo criterio de texto que la búsqueda de Contactos
 * (sin acentos ni mayúsculas, comodines escapados) para reusar el índice de trigramas `message_text_trgm_idx`.
 * Solo lee lo que dijo la persona: lo que respondió el equipo o el agente no cuenta. Nombre exacto, no por partes.
 */
function escribioElNombre(org: string, id: string): SQL {
  const nombre = sql`(select lower(translate(n.name, ${UNACCENT_FROM}, ${UNACCENT_TO})) from (
      select name from service where organization_id = ${org} and id = ${id}
      union all
      select name from combo where organization_id = ${org} and id = ${id}) n
    where char_length(btrim(n.name)) >= ${MIN_CARACTERES_NOMBRE} limit 1)`;
  const patron = sql`'%' || replace(replace(replace(btrim(${nombre}), '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%'`;
  return sql`exists (select 1 from message mm join conversation cvm on cvm.id = mm.conversation_id
    where mm.organization_id = ${org} and cvm.organization_id = ${org} and cvm.contact_id = ${C_ID}
      and cvm.is_test = false and mm.direction = 'in'
      and lower(translate(mm.text, ${UNACCENT_FROM}, ${UNACCENT_TO})) like ${patron})`;
}

/** Condiciones SQL del segmento (todas se combinan con AND). */
export function condicionesDeFiltros(org: string, f: Filtros, ahora: Date): SQL[] {
  const out: SQL[] = [];

  if (f.cliente === "si") out.push(esClienteSql(org));
  if (f.cliente === "no") out.push(sql`not ${esClienteSql(org)}`);

  switch (f.agenda) {
    case "no_agendo":
      out.push(sql`not ${yaAgendoSql(org)}`);
      break;
    case "con_cita":
      out.push(citaDelContacto(org, sql`b.status in ('agendada','pendiente_pago')`));
      break;
    case "asistio":
      out.push(citaDelContacto(org, sql`b.status = 'realizada'`));
      break;
    case "no_llego":
      out.push(citaDelContacto(org, sql`b.status = 'no_show'`));
      out.push(sql`not ${citaDelContacto(org, sql`b.status = 'realizada'`)}`);
      break;
    default:
      break;
  }

  if (f.consultaHaceDias > 0) {
    const corte = new Date(ahora.getTime() - f.consultaHaceDias * 86_400_000).toISOString();
    // La última vez que escribió; si nunca escribió (contacto importado), cuenta desde que se registró.
    out.push(sql`coalesce("conversation"."last_inbound_at", ${C_CREADO}) <= ${corte}::timestamp`);
  }

  const { origen } = origenEfectivo(f);
  if (origen === "sin_anuncio") out.push(sql`not ${vinoDeAnuncio(org)}`);
  if (origen === "anuncio") {
    const extras: SQL[] = [];
    if (f.anuncioId) extras.push(sql`a.source_id = ${f.anuncioId}`);
    if (f.campanaId) {
      extras.push(sql`exists (select 1 from meta_ad m where m.organization_id = ${org} and m.ad_id = a.source_id and m.campaign_id = ${f.campanaId})`);
    }
    out.push(vinoDeAnuncio(org, extras.length > 0 ? and(...extras) : undefined));
  }

  if (f.servicioRealizadoId) {
    const id = f.servicioRealizadoId;
    out.push(sql`(
      exists (select 1 from service_sale s left join service_sale_item i on i.sale_id = s.id
        where s.organization_id = ${org} and s.contact_id = ${C_ID}
          and (i.service_id = ${id} or i.combo_id = ${id} or s.service_id = ${id} or s.combo_id = ${id}))
      or ${citaDelContacto(org, sql`b.status = 'realizada' and (b.service_id = ${id} or b.combo_id = ${id})`)}
    )`);
  }

  if (f.servicioInteresId) {
    const id = f.servicioInteresId;
    // Cuatro fuentes, cualquiera basta: el registro estructurado (`contact_interest`: lo que preguntó por chat, el anuncio
    // con flujo al llegar o lo marcado a mano), el anuncio de origen (también el de antes del registro, vía `ad_flow`)
    // cualquier cita que pidió, aunque la cancelara, y lo que ESCRIBIÓ: un mensaje suyo que nombra el servicio.
    out.push(sql`(
      exists (select 1 from contact_interest ci
        where ci.organization_id = ${org} and ci.contact_id = ${C_ID}
          and (ci.service_id = ${id} or ci.combo_id = ${id}))
      or exists (select 1 from ad_attribution a
        join conversation cvx on cvx.id = a.conversation_id
        join ad_flow f on f.organization_id = a.organization_id and f.source_id = a.source_id
        where a.organization_id = ${org} and a.contact_id = ${C_ID} and cvx.is_test = false
          and (f.service_id = ${id} or f.combo_id = ${id}))
      or ${citaDelContacto(org, sql`(b.service_id = ${id} or b.combo_id = ${id})`)}
      or ${escribioElNombre(org, id)}
    )`);
  }
  return out;
}

/* ─── Lecturas ─── */

export type FilaLiviana = {
  id: string;
  nombre: string;
  channel: ContactoAlcance["channel"];
  waIdentity: string;
  phone: string | null;
  waUserId: string | null;
  optedOutAt: Date | null;
  consentAt?: Date | null;
  createdAt: Date;
  convId: string | null;
  ultimoEntrante: Date | null;
  tienePrueba: boolean;
};

async function leerCoincidentes(org: string, f: Filtros, ahora: Date): Promise<{ filas: FilaLiviana[]; truncado: boolean }> {
  const c = schema.contact;
  const cv = schema.conversation;
  const filas = await getDb()
    .select({
      id: c.id,
      nombre: c.name,
      channel: c.channel,
      waIdentity: c.waIdentity,
      phone: c.phone,
      waUserId: c.waUserId,
      optedOutAt: c.optedOutAt,
      consentAt: c.whatsappConsentAt,
      createdAt: c.createdAt,
      convId: cv.id,
      ultimoEntrante: cv.lastInboundAt,
      tienePrueba: sql<boolean>`exists (select 1 from conversation ct where ct.organization_id = ${org} and ct.contact_id = ${C_ID} and ct.is_test = true)`,
    })
    .from(c)
    // Un contacto tiene a lo sumo UN chat real (índice único): el join no multiplica filas.
    .leftJoin(cv, and(eq(cv.contactId, c.id), eq(cv.organizationId, c.organizationId), eq(cv.isTest, false)))
    .where(scoped(c.organizationId, org, eq(c.channel, "whatsapp"), isNull(c.archivedAt), ...condicionesDeFiltros(org, f, ahora)))
    .orderBy(asc(c.name), asc(c.id))
    .limit(LIMITE_ANALISIS + 1);
  const truncado = filas.length > LIMITE_ANALISIS;
  return { filas: truncado ? filas.slice(0, LIMITE_ANALISIS) : filas, truncado };
}

/** Llaves de TODOS los contactos de baja (aunque no entren en el segmento): su otra identidad no debe recibir nada. */
export async function llavesDeBaja(org: string): Promise<Set<string>> {
  const c = schema.contact;
  const rows = await getDb()
    .select({ channel: c.channel, waIdentity: c.waIdentity, phone: c.phone, waUserId: c.waUserId })
    .from(c)
    .where(scoped(c.organizationId, org, eq(c.channel, "whatsapp"), isNotNull(c.optedOutAt)))
    .limit(LIMITE_BAJAS);
  const keys = new Set<string>();
  for (const r of rows) for (const k of ignoreKeysOfContact(r)) keys.add(k);
  return keys;
}

type Detalle = Pick<ContactoVistaDto, "esCliente" | "origen" | "ultimaCita" | "comprado" | "interes">;

/** Los datos de detalle de UNA página de contactos (≤100): anuncio de origen, última cita, lo comprado y el interés. */
async function leerDetalle(org: string, ids: readonly string[]): Promise<Map<string, Detalle>> {
  const out = new Map<string, Detalle>();
  if (ids.length === 0) return out;
  const c = schema.contact;
  const nombreServicio = sql.raw("coalesce(case when sv.deleted_at is null then sv.name end, cb.name)");
  const rows = await getDb()
    .select({
      id: c.id,
      esCliente: sql<boolean>`${esClienteSql(org)}`,
      origen: sql<string | null>`(
        select coalesce(nullif(a.headline, ''), m.ad_name, a.source_id)
        from ad_attribution a
        join conversation cvx on cvx.id = a.conversation_id
        left join meta_ad m on m.organization_id = a.organization_id and m.ad_id = a.source_id
        where a.organization_id = ${org} and a.contact_id = ${C_ID} and cvx.is_test = false
        order by a.created_at desc limit 1)`,
      ultimaCita: sql<string | null>`(
        select to_char(b.scheduled_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || '|' || b.status
        from booking b
        where b.organization_id = ${org} and b.contact_id = ${C_ID} and b.kind = 'session' and b.is_test = false
          and b.status in ${ESTADOS_AGENDADOS}
        order by b.scheduled_at desc, b.id desc limit 1)`,
      comprado: sql<string | null>`(
        select coalesce(
          (select string_agg(coalesce(nullif(i.note, ''), ${nombreServicio}), ', ' order by i.position)
             from service_sale_item i
             left join service sv on sv.id = i.service_id
             left join combo cb on cb.id = i.combo_id
            where i.sale_id = s.id),
          (select name from service where id = s.service_id),
          (select name from combo where id = s.combo_id))
        from service_sale s
        where s.organization_id = ${org} and s.contact_id = ${C_ID}
        order by s.created_at desc, s.id desc limit 1)`,
      // Cada servicio u oferta una sola vez, con DÓNDE se supo («Barba (conversación, cita)»). Las fuentes se ordenan
      // para que el texto sea estable.
      interes: sql<string | null>`(
        select string_agg(nm || ' (' || fuentes || ')', ', ' order by nm) from (
          select nm, string_agg(distinct src, ', ' order by src) as fuentes from (
            select ${nombreServicio} as nm, 'conversación' as src
              from contact_interest ci
              left join service sv on sv.id = ci.service_id
              left join combo cb on cb.id = ci.combo_id
             where ci.organization_id = ${org} and ci.contact_id = ${C_ID} and ci.source = 'agent'
            union all
            select ${nombreServicio}, 'anuncio'
              from contact_interest ci
              left join service sv on sv.id = ci.service_id
              left join combo cb on cb.id = ci.combo_id
             where ci.organization_id = ${org} and ci.contact_id = ${C_ID} and ci.source = 'ad'
            union all
            select ${nombreServicio}, 'marcado a mano'
              from contact_interest ci
              left join service sv on sv.id = ci.service_id
              left join combo cb on cb.id = ci.combo_id
             where ci.organization_id = ${org} and ci.contact_id = ${C_ID} and ci.source = 'manual'
            union all
            select ${nombreServicio}, 'anuncio'
              from ad_attribution a
              join conversation cvx on cvx.id = a.conversation_id
              join ad_flow f on f.organization_id = a.organization_id and f.source_id = a.source_id
              left join service sv on sv.id = f.service_id
              left join combo cb on cb.id = f.combo_id
             where a.organization_id = ${org} and a.contact_id = ${C_ID} and cvx.is_test = false
            union all
            select ${nombreServicio}, 'cita'
              from booking b
              left join service sv on sv.id = b.service_id
              left join combo cb on cb.id = b.combo_id
             where b.organization_id = ${org} and b.contact_id = ${C_ID} and b.kind = 'session' and b.is_test = false
          ) u where nm is not null group by nm order by nm limit 3
        ) t)`,
    })
    .from(c)
    .where(scoped(c.organizationId, org, inArray(c.id, [...ids])));
  for (const r of rows) {
    const [fecha, estado] = (r.ultimaCita ?? "").split("|");
    out.set(r.id, {
      esCliente: !!r.esCliente,
      origen: r.origen ?? null,
      ultimaCita: fecha && estado ? { fecha, estado } : null,
      comprado: r.comprado ?? null,
      interes: r.interes ?? null,
    });
  }
  return out;
}

/* ─── La vista previa ─── */

export type DepsVistaPrevia = {
  ahora(): Date;
  coincidentes: typeof leerCoincidentes;
  ignoradas(org: string): Promise<ReadonlySet<string>>;
  bajas: typeof llavesDeBaja;
  detalle: typeof leerDetalle;
};

export const depsReales: DepsVistaPrevia = {
  ahora: () => new Date(),
  coincidentes: leerCoincidentes,
  ignoradas: (org) => ignoredKeySet(org, "whatsapp"),
  bajas: llavesDeBaja,
  detalle: leerDetalle,
};

const excluidosEnCero = () => Object.fromEntries(MOTIVOS.map((m) => [m, 0])) as VistaPreviaDto["excluidos"];

/**
 * Lee el segmento y decide quién está listo y quién queda excluido (con su motivo). Es lo que comparten la vista previa
 * y las campañas (Paso 3): la audiencia de una campaña se calcula con EXACTAMENTE las mismas reglas que se vieron antes
 * de crearla. LANZA si no puede leer la lista de ignorados o las bajas (falla cerrado).
 */
export async function evaluarSegmento(
  organizationId: string,
  filtros: Filtros,
  exigirConsentimiento = false,
  deps: DepsVistaPrevia = depsReales,
  ahora: Date = deps.ahora()
): Promise<{ filas: FilaLiviana[]; alcance: Map<string, Alcance>; truncado: boolean; ahora: Date }> {
  const [{ filas, truncado }, ignoradas, bajas] = await Promise.all([
    deps.coincidentes(organizationId, filtros, ahora),
    deps.ignoradas(organizationId),
    deps.bajas(organizationId),
  ]);
  const contactos: ContactoAlcance[] = filas.map((f) => ({
    id: f.id,
    channel: f.channel,
    waIdentity: f.waIdentity,
    phone: f.phone,
    waUserId: f.waUserId,
    createdAt: f.createdAt,
    optedOut: f.optedOutAt !== null,
    tieneChatReal: f.convId !== null,
    tienePrueba: !!f.tienePrueba,
    ultimoEntrante: f.ultimoEntrante,
    consintio: !!f.consentAt,
  }));
  const alcance = evaluarAlcance(contactos, { ignoradas, bajas, ahora, modo: filtros.modo, exigirConsentimiento });
  return { filas, alcance, truncado, ahora };
}

/**
 * Calcula la vista previa. LANZA si no puede leer la lista de ignorados o las bajas: ante la duda no se muestra
 * «listo» (falla cerrado, como el resto del sistema).
 */
export async function calcularVistaPrevia(
  organizationId: string,
  input: VistaPreviaInput,
  deps: DepsVistaPrevia = depsReales
): Promise<VistaPreviaDto> {
  const ahora = deps.ahora();
  const { filtros, ver, pagina, porPagina } = input;
  const base = { generadoEn: ahora.toISOString(), modo: filtros.modo, limiteAnalisis: LIMITE_ANALISIS };
  const vacio = (): VistaPreviaDto => ({
    ...base,
    truncado: false,
    totales: { coinciden: 0, listos: 0, excluidos: 0 },
    listos: { enVentana: 0, soloPlantilla: 0, abreChat: 0 },
    excluidos: excluidosEnCero(),
    lista: { items: [], total: 0, pagina, porPagina },
  });
  // «Viene de un anuncio» y «no vino de un anuncio» a la vez no puede dar a nadie.
  if (origenEfectivo(filtros).imposible) return vacio();

  const { filas, alcance, truncado } = await evaluarSegmento(organizationId, filtros, input.exigirConsentimiento, deps, ahora);
  const resumen = resumirAlcance(alcance.values());

  const visibles = filas.filter((f) => coincideConVer(alcance.get(f.id)!, ver));
  const desde = (pagina - 1) * porPagina;
  const pag = visibles.slice(desde, desde + porPagina);
  const detalle = await deps.detalle(organizationId, pag.map((f) => f.id));

  const items: ContactoVistaDto[] = pag.map((f) => {
    const a: Alcance = alcance.get(f.id)!;
    const d = detalle.get(f.id);
    return {
      id: f.id,
      nombre: f.nombre,
      telefono: f.phone,
      estado: a.listo ? "listo" : "excluido",
      via: a.listo ? a.via : null,
      motivo: a.listo ? null : a.motivo,
      esCliente: d?.esCliente ?? false,
      origen: d?.origen ?? null,
      ultimaConsulta: f.ultimoEntrante ? f.ultimoEntrante.toISOString() : null,
      ultimaCita: d?.ultimaCita ?? null,
      comprado: d?.comprado ?? null,
      interes: d?.interes ?? null,
    };
  });

  return {
    ...base,
    truncado,
    totales: { coinciden: resumen.coinciden, listos: resumen.listos, excluidos: resumen.excluidos },
    listos: resumen.porVia,
    excluidos: resumen.porMotivo,
    lista: { items, total: visibles.length, pagina, porPagina },
  };
}

/* ─── Opciones de los filtros ─── */

/** Servicios, ofertas, anuncios y campañas que hay en el negocio, para llenar los desplegables. */
export async function cargarOpciones(org: string): Promise<OpcionesSegmentosDto> {
  const db = getDb();
  const sv = schema.service;
  const cb = schema.combo;
  const [servicios, ofertas, anuncios] = await Promise.all([
    db
      .select({ id: sv.id, nombre: sv.name })
      .from(sv)
      .where(scoped(sv.organizationId, org, isNull(sv.deletedAt), eq(sv.isOther, false)))
      .orderBy(asc(sv.name))
      .limit(500),
    db.select({ id: cb.id, nombre: cb.name }).from(cb).where(scoped(cb.organizationId, org)).orderBy(asc(cb.name)).limit(200),
    db.execute<{ id: string; nombre: string; contactos: number; campana_id: string | null; campana: string | null }>(sql`
      select a.source_id as id,
             coalesce(max(m.ad_name), max(nullif(a.headline, '')), a.source_id) as nombre,
             count(distinct a.contact_id)::int as contactos,
             max(m.campaign_id) as campana_id,
             max(m.campaign_name) as campana
        from ad_attribution a
        join conversation cvx on cvx.id = a.conversation_id
        left join meta_ad m on m.organization_id = a.organization_id and m.ad_id = a.source_id
       where a.organization_id = ${org} and cvx.is_test = false and a.source_id is not null
       group by a.source_id
       order by contactos desc, nombre asc
       limit 200`),
  ]);
  const filasAnuncios = Array.isArray(anuncios) ? anuncios : ((anuncios as { rows?: unknown[] }).rows ?? []);
  const lista = filasAnuncios as { id: string; nombre: string; contactos: number; campana_id: string | null; campana: string | null }[];

  const campanas = new Map<string, { id: string; nombre: string; contactos: number }>();
  for (const a of lista) {
    if (!a.campana_id) continue;
    const prev = campanas.get(a.campana_id);
    // Suma por anuncio: un contacto no suele venir de dos anuncios de la misma campaña, y es solo una referencia.
    campanas.set(a.campana_id, { id: a.campana_id, nombre: a.campana || a.campana_id, contactos: (prev?.contactos ?? 0) + a.contactos });
  }
  return {
    servicios: [
      ...servicios.map((s) => ({ ...s, tipo: "servicio" as const })),
      ...ofertas.map((o) => ({ ...o, tipo: "oferta" as const })),
    ],
    anuncios: lista.map((a) => ({ id: a.id, nombre: a.nombre, contactos: a.contactos, campanaId: a.campana_id })),
    campanas: [...campanas.values()].sort((x, y) => y.contactos - x.contactos),
  };
}
