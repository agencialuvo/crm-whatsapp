import { appSecretsOf } from "@/server/inbox/webhook";
import path from "node:path";
import postgres from "postgres";
import type { ZodIssue } from "zod";
import { getDb, PG_CONNECTION_OPTIONS, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { envSchema, safeParseEnv, type Env } from "@/lib/env";
import { watchUrlOk } from "@/lib/google-watch";
import { leerConfigDespacho } from "@/server/brains/config";
import { GENERATED_SECRETS, PLACEHOLDER_PREFIX } from "@/server/doctor/init-env";
import { probeMediaDir } from "@/server/media-dir";
import { diagnosticarR2 } from "@/server/storage/config";
import { testConnection, type ConnectionCheck } from "@/server/whatsapp/connect";
import {
  getCredentialsByOrg,
  tokenLast4,
  type Credentials,
} from "@/server/whatsapp/credentials";

/**
 * `pnpm doctor` — las comprobaciones, una por línea, con el arreglo exacto de
 * cada ✗. Nada aquí imprime: devuelve resultados y el CLI (scripts/doctor.ts)
 * los formatea. Lo que toca red o disco recibe su sonda por parámetro para
 * poder probarse sin Postgres ni Meta.
 *
 * Regla de la casa (constitución I): jamás un secreto en la salida. De las
 * variables secretas solo se dice que están definidas y cuánto miden; de la
 * URL de la base, todo menos la contraseña; del token de WhatsApp, los
 * últimos 4 caracteres, como en la UI.
 */

export type CheckStatus = "ok" | "fail" | "warn" | "skip";

export type CheckResult = {
  status: CheckStatus;
  label: string;
  detail?: string;
  /** Comando o acción exacta para arreglarlo (en todo ✗ y en los avisos). */
  fix?: string;
};

/* ---------- Variables de entorno ---------- */

/**
 * Las variables que el arranque exige: las del esquema sin default ni
 * `.optional()`. Derivadas del esquema, no copiadas: si env.ts gana una
 * obligatoria, el doctor la comprueba solo.
 */
export function requiredEnvKeys(): string[] {
  return Object.entries(envSchema.shape)
    .filter(([, type]) => !type.isOptional())
    .map(([key]) => key);
}

/** Variables cuyo valor jamás se imprime (ni entero ni en parte). */
const SECRET_KEYS = new Set<string>([
  ...Object.keys(GENERATED_SECRETS),
  "DATABASE_URL",
  "OPENROUTER_API_TOKEN",
  "META_APP_SECRET",
  "BOT_API_KEY",
]);

const FIX: Record<string, string> = {
  APP_BASE_URL:
    "en .env: APP_BASE_URL=https://crm.tudominio.com (con docker compose en esta máquina: https://localhost)",
  DATABASE_URL:
    "en .env: DATABASE_URL=postgresql://postgres:<POSTGRES_PASSWORD>@postgres:5432/vocero (docker compose) o ...@localhost:5432/vocero (docker-compose.dev.yml)",
  DOMAIN:
    "en .env: DOMAIN=crm.tudominio.com (o localhost para probar aquí); solo lo usa docker compose para el HTTPS de Caddy",
};

export function fixFor(key: string): string {
  if (key in GENERATED_SECRETS) {
    const { openssl } = GENERATED_SECRETS[key as keyof typeof GENERATED_SECRETS];
    const extra = key === "POSTGRES_PASSWORD" ? " (la misma dentro de DATABASE_URL)" : "";
    return `genera uno nuevo con: ${openssl}  y pégalo en .env${extra}; sin .env todavía, pnpm init-env los genera todos`;
  }
  return FIX[key] ?? "revisa la guía de esa variable en .env.example";
}

/** `postgresql://usuario:***@host:puerto/base` — todo menos la contraseña. */
export function redactDatabaseUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.username || "?"}:***@${u.host}${u.pathname}`;
  } catch {
    return "(no se pudo interpretar como URL)";
  }
}

export function describeValue(key: string, value: string): string {
  if (key === "DATABASE_URL") return redactDatabaseUrl(value);
  if (SECRET_KEYS.has(key)) return `definida (${value.length} caracteres)`;
  return value;
}

/** El mensaje de zod en español y sin el valor (zod no lo incluye, pero por si acaso). */
export function translateIssue(issue: ZodIssue): string {
  switch (issue.code) {
    case "invalid_type":
      return issue.received === "undefined"
        ? "falta"
        : `tipo inválido (se esperaba ${issue.expected})`;
    case "invalid_string":
      return issue.validation === "url"
        ? "no es una URL válida (debe empezar por http:// o https://)"
        : issue.message;
    case "too_small":
      return `demasiado corta: mínimo ${issue.minimum} caracteres`;
    default:
      return issue.message;
  }
}

function hasPlaceholder(value: string | undefined): value is string {
  return typeof value === "string" && value.includes(PLACEHOLDER_PREFIX);
}

function checkVar(
  key: string,
  value: string | undefined,
  issue: ZodIssue | undefined,
  required: boolean
): CheckResult {
  if (hasPlaceholder(value)) {
    return {
      status: "fail",
      label: key,
      detail: `sigue con el valor de ejemplo (${PLACEHOLDER_PREFIX}…)`,
      fix: fixFor(key),
    };
  }
  if (issue) {
    return { status: "fail", label: key, detail: translateIssue(issue), fix: fixFor(key) };
  }
  const present = typeof value === "string" && value !== "";
  if (!present) {
    return required
      ? { status: "fail", label: key, detail: "falta", fix: fixFor(key) }
      : { status: "skip", label: key, detail: "no definida (opcional)" };
  }
  return { status: "ok", label: key, detail: describeValue(key, value) };
}

export type EnvEvaluation = { results: CheckResult[]; env: Env | null };

/**
 * Pasa el entorno por el MISMO esquema que el arranque (safeParseEnv) y
 * devuelve una línea por variable obligatoria, más una por cada opcional que
 * tenga un problema (también tumban el arranque) o siga con su placeholder.
 */
export function evaluateEnv(source: Record<string, string | undefined>): EnvEvaluation {
  const parsed = safeParseEnv(source);
  const issues = new Map<string, ZodIssue>();
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "");
      if (key && !issues.has(key)) issues.set(key, issue);
    }
  }

  const results: CheckResult[] = [];
  const seen = new Set<string>();
  for (const key of requiredEnvKeys()) {
    seen.add(key);
    results.push(checkVar(key, source[key], issues.get(key), true));
  }
  for (const [key, issue] of issues) {
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(checkVar(key, source[key], issue, false));
  }
  for (const [key, value] of Object.entries(source)) {
    if (seen.has(key) || !hasPlaceholder(value)) continue;
    if ((COMPOSE_ONLY_KEYS as readonly string[]).includes(key)) continue; // las lista evaluateComposeEnv
    seen.add(key);
    results.push(checkVar(key, value, undefined, false));
  }
  return { results, env: parsed.success ? parsed.data : null };
}

/** Variables que no lee la app pero sí docker-compose.yml (Ruta B). */
export const COMPOSE_ONLY_KEYS = ["DOMAIN", "POSTGRES_PASSWORD"] as const;

export function evaluateComposeEnv(source: Record<string, string | undefined>): CheckResult[] {
  const results: CheckResult[] = [];
  for (const key of COMPOSE_ONLY_KEYS) {
    const value = source[key];
    if (hasPlaceholder(value)) {
      results.push(checkVar(key, value, undefined, true));
    } else if (typeof value === "string" && value !== "") {
      results.push({ status: "ok", label: key, detail: describeValue(key, value) });
    } else {
      results.push({
        status: "skip",
        label: key,
        detail: "no definida: solo la usa docker compose (Ruta B)",
        fix: fixFor(key),
      });
    }
  }

  // docker compose arma la DATABASE_URL de la app con POSTGRES_PASSWORD; la
  // de .env solo la leen pnpm dev y este doctor. Si no coinciden, lo que se
  // prueba aquí no es lo que correrá en el contenedor.
  const password = source.POSTGRES_PASSWORD;
  const url = source.DATABASE_URL;
  if (password && url && !hasPlaceholder(password) && !hasPlaceholder(url)) {
    try {
      const u = new URL(url);
      if (u.hostname === "postgres" && decodeURIComponent(u.password) !== password) {
        results.push({
          status: "warn",
          label: "POSTGRES_PASSWORD",
          detail: "no es la contraseña que lleva DATABASE_URL",
          fix: "deja la misma en las dos: docker compose usa POSTGRES_PASSWORD para la base y para la app; DATABASE_URL de .env solo la leen pnpm dev y pnpm doctor",
        });
      }
    } catch {
      // la URL inválida ya salió como ✗ en evaluateEnv
    }
  }
  return results;
}

/* ---------- Base de datos ---------- */

export type DbProbe = (url: string) => Promise<void>;

/** Un `select 1` con las mismas opciones de conexión que la app. */
export const probeDatabase: DbProbe = async (url) => {
  const sql = postgres(url, { max: 1, connect_timeout: 5, ...PG_CONNECTION_OPTIONS });
  try {
    await sql`select 1`;
  } finally {
    await sql.end({ timeout: 1 }).catch(() => {});
  }
};

export async function checkDatabase(
  url: string,
  probe: DbProbe = probeDatabase
): Promise<CheckResult> {
  const started = Date.now();
  try {
    await probe(url);
    return {
      status: "ok",
      label: "DATABASE_URL",
      detail: `select 1 respondió en ${Date.now() - started} ms (${redactDatabaseUrl(url)})`,
    };
  } catch (err) {
    return describeDbError(err, url);
  }
}

export function describeDbError(err: unknown, url: string): CheckResult {
  const code = String((err as { code?: unknown } | null)?.code ?? "");
  const message = err instanceof Error ? err.message : String(err);
  let hostname = "";
  try {
    hostname = new URL(url).hostname;
  } catch {}
  const where = redactDatabaseUrl(url);
  const label = "DATABASE_URL";

  if ((code === "ENOTFOUND" || code === "EAI_AGAIN") && hostname === "postgres") {
    return {
      status: "skip",
      label,
      detail: `el host "postgres" solo existe dentro de la red de docker compose: desde aquí no se puede probar (${where})`,
      fix: "arranca con docker compose up -d y comprueba docker compose ps y docker compose logs app: la app valida la conexión al arrancar y /api/health responde ok cuando la base contesta",
    };
  }
  switch (code) {
    case "ECONNREFUSED":
      return {
        status: "fail",
        label,
        detail: `nada escucha en ${where}`,
        fix: "arranca Postgres: docker compose -f docker-compose.dev.yml up -d (desarrollo local) o docker compose up -d postgres (Ruta B), o corrige host y puerto en DATABASE_URL",
      };
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return {
        status: "fail",
        label,
        detail: `el host no resuelve (${where})`,
        fix: "corrige el host de DATABASE_URL: localhost con docker-compose.dev.yml, postgres dentro de docker compose",
      };
    case "CONNECT_TIMEOUT":
      return {
        status: "fail",
        label,
        detail: `no respondió en 5 s (${where})`,
        fix: "revisa que Postgres esté arriba y que el puerto sea alcanzable desde esta máquina",
      };
    case "28P01":
    case "28000":
      return {
        status: "fail",
        label,
        detail: `usuario o contraseña rechazados (${where})`,
        fix: "la contraseña de DATABASE_URL debe ser la de Postgres (en docker compose, POSTGRES_PASSWORD); si cambiaste la contraseña después del primer arranque, Postgres conserva la vieja en su volumen",
      };
    case "3D000":
      return {
        status: "fail",
        label,
        detail: `la base de datos no existe (${where})`,
        fix: "créala (CREATE DATABASE vocero) o deja que docker compose la cree con POSTGRES_DB=vocero",
      };
    default:
      return {
        status: "fail",
        label,
        detail: `${message} (${where})`,
        fix: "revisa DATABASE_URL en .env y que Postgres esté arriba",
      };
  }
}

/* ---------- Adjuntos ---------- */

/**
 * El mismo sondeo que hacen el arranque y `/api/health` (`mediaWritable`,
 * #82): escribir de verdad y borrar el rastro. Sin caché: aquí se quiere la
 * respuesta de ahora.
 */
export async function checkMediaDir(dir: string): Promise<CheckResult> {
  const media = await probeMediaDir(path.resolve(dir));
  if (media.writable) {
    return { status: "ok", label: "MEDIA_DIR", detail: `${media.dir} es escribible` };
  }
  return {
    status: "fail",
    label: "MEDIA_DIR",
    detail: `${media.dir} no es escribible (${media.code}): adjuntos, logo e icono no se podrían guardar`,
    fix: "fuera de Docker: apunta MEDIA_DIR a un directorio escribible (o quítala: el default es ./.dev-media). En Docker no la definas: la imagen usa /data/media y docker compose monta el volumen en /data",
  };
}

/**
 * 048 — El conector de Cloudflare R2 (opcional, apagado por defecto). Con la bandera encendida comprueba las cuatro
 * variables y que el bucket responda; apagado no hace nada: los archivos viven en MEDIA_DIR.
 */
export async function checkR2(
  source: Record<string, string | undefined>,
  deps: { probe?: () => Promise<{ status: "off" | "incomplete" | "ok" | "fail"; bucket?: string; detail?: string }> } = {}
): Promise<CheckResult[]> {
  const d = diagnosticarR2(source);
  if (d.estado === "off") {
    return [{ status: "skip", label: "R2_STORAGE", detail: "apagado: los archivos de Medios viven en MEDIA_DIR", fix: "para guardarlos en Cloudflare R2: R2_STORAGE=on más R2_ENDPOINT, R2_BUCKET_NAME, R2_ACCESS_KEY_ID y R2_SECRET_ACCESS_KEY (guía en docs/almacenamiento-r2.md)" }];
  }
  if (d.estado === "incompleto") {
    return [{ status: "fail", label: "R2", detail: d.mensaje, fix: "Cloudflare → R2 → tu bucket y Manage API tokens; ponlas en .env (R2_ENDPOINT sin el nombre del bucket)" }];
  }
  const probe = deps.probe ?? (async () => (await import("@/server/storage/health")).probeR2());
  const r = await probe();
  if (r.status === "ok") return [{ status: "ok", label: "R2", detail: `el bucket ${r.bucket} responde` }];
  return [{ status: "fail", label: "R2", detail: `no se pudo hablar con el bucket${r.bucket ? ` ${r.bucket}` : ""}: ${r.detail ?? "error"}`, fix: "revisa R2_ENDPOINT (sin el nombre del bucket), las llaves y que el token tenga Object Read & Write sobre ese bucket" }];
}

/* ---------- WhatsApp (Meta) ---------- */

export type StoredWhatsApp = {
  organization: string;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  /** null = la fila existe pero no se pudo descifrar con la ENCRYPTION_KEY actual. */
  credentials: Credentials | null;
};

/**
 * Las conexiones guardadas, organización por organización y por la misma
 * puerta que usa la app (getCredentialsByOrg: query acotada + descifrado).
 * Vocero raíz no tiene credenciales de WhatsApp en el entorno: viven cifradas
 * en la base.
 */
export async function loadWhatsAppCredentials(): Promise<StoredWhatsApp[]> {
  const db = getDb();
  const orgs = await db
    .select({ id: schema.organization.id, name: schema.organization.name })
    .from(schema.organization);
  const out: StoredWhatsApp[] = [];
  for (const org of orgs) {
    try {
      const credentials = await getCredentialsByOrg(org.id);
      if (!credentials) continue;
      out.push({
        organization: org.name,
        phoneNumberId: credentials.phoneNumberId,
        displayPhoneNumber: credentials.displayPhoneNumber,
        credentials,
      });
    } catch (err) {
      // La fila está, pero el token no descifra: ENCRYPTION_KEY distinta.
      // Cualquier otro error (tabla ausente, BD caída) sí sube.
      if (!isDecryptError(err)) throw err;
      const rows = await db
        .select({
          phoneNumberId: schema.metaCredentials.phoneNumberId,
          displayPhoneNumber: schema.metaCredentials.displayPhoneNumber,
        })
        .from(schema.metaCredentials)
        .where(scoped(schema.metaCredentials.organizationId, org.id))
        .limit(1);
      const row = rows[0];
      if (row) {
        out.push({ organization: org.name, ...row, credentials: null });
      }
    }
  }
  return out;
}

function isDecryptError(err: unknown): boolean {
  // GCM con otra clave: "Unsupported state or unable to authenticate data".
  const message = err instanceof Error ? err.message : "";
  return /unable to authenticate|unsupported state|ENCRYPTION_KEY/i.test(message);
}

export type WhatsAppDeps = {
  load?: () => Promise<StoredWhatsApp[]>;
  test?: (phoneNumberId: string, token: string) => Promise<ConnectionCheck>;
};

/**
 * Una llamada de prueba a Meta por conexión guardada, con el mismo
 * testConnection del wizard (GET del número con el token). Sin conexión
 * guardada no es un fallo: WhatsApp se conecta desde la app.
 */
export async function checkWhatsApp(deps: WhatsAppDeps = {}): Promise<CheckResult[]> {
  const load = deps.load ?? loadWhatsAppCredentials;
  const test = deps.test ?? testConnection;

  let stored: StoredWhatsApp[];
  try {
    stored = await load();
  } catch (err) {
    const code = String((err as { code?: unknown } | null)?.code ?? "");
    if (code === "42P01") {
      return [
        {
          status: "skip",
          label: "WhatsApp",
          detail: "las tablas no existen todavía: las migraciones corren al arrancar la app",
          fix: "docker compose up -d (o pnpm db:migrate en desarrollo) y vuelve a correr pnpm doctor",
        },
      ];
    }
    return [
      {
        status: "warn",
        label: "WhatsApp",
        detail: `no se pudieron leer las conexiones guardadas: ${err instanceof Error ? err.message : String(err)}`,
        fix: "revisa la conexión a la base de datos",
      },
    ];
  }

  if (stored.length === 0) {
    return [
      {
        status: "skip",
        label: "WhatsApp",
        detail: "sin conexión guardada: se conecta desde la app (Configuración → WhatsApp), no es parte de la instalación",
      },
    ];
  }

  const results: CheckResult[] = [];
  for (const item of stored) {
    const label = `WhatsApp ${item.displayPhoneNumber ?? item.phoneNumberId} (${item.organization})`;
    if (!item.credentials) {
      results.push({
        status: "fail",
        label,
        detail: "el token guardado no se pudo descifrar: la ENCRYPTION_KEY no es la misma con la que se guardó",
        fix: "restaura la ENCRYPTION_KEY original o vuelve a pegar el token en Configuración → WhatsApp",
      });
      continue;
    }
    const { token, phoneNumberId } = item.credentials;
    let check: ConnectionCheck;
    try {
      check = await test(phoneNumberId, token);
    } catch (err) {
      results.push({
        status: "warn",
        label,
        detail: `la prueba contra Meta falló: ${err instanceof Error ? err.message : String(err)}`,
        fix: "reintenta en unos minutos",
      });
      continue;
    }
    if (check.ok) {
      const name = check.verifiedName ? ` (${check.verifiedName})` : "";
      results.push({
        status: "ok",
        label,
        detail: `Meta respondió ${check.displayPhoneNumber}${name} · token …${tokenLast4(token)}`,
      });
    } else if (check.code === "invalid_token") {
      results.push({
        status: "fail",
        label,
        detail: `${check.message} (token …${tokenLast4(token)})`,
        fix: "Configuración → WhatsApp: pega un token vigente (modo directo: token de usuario del sistema, que no expira)",
      });
    } else if (check.code === "meta_unavailable") {
      results.push({ status: "warn", label, detail: check.message, fix: "reintenta en unos minutos" });
    } else {
      results.push({
        status: "fail",
        label,
        detail: check.message,
        fix: "revisa el Phone Number ID y el token en Configuración → WhatsApp",
      });
    }
  }
  return results;
}

/* ---------- IA (opcional) ---------- */

export function checkAi(env: Env): CheckResult {
  if (!env.OPENROUTER_API_TOKEN) {
    return {
      status: "skip",
      label: "OPENROUTER_API_TOKEN",
      detail: "no definida: el CRM funciona completo salvo el agente y el Laboratorio",
      fix: "para activarlos, OPENROUTER_API_TOKEN y OPENROUTER_MODEL en .env (guía en .env.example)",
    };
  }
  if (!env.OPENROUTER_MODEL) {
    return {
      status: "warn",
      label: "OPENROUTER_API_TOKEN",
      detail: "definida, pero sin OPENROUTER_MODEL el agente no sabe qué modelo pedir",
      fix: "en .env: OPENROUTER_MODEL=anthropic/claude-sonnet-4.5 (u otro de openrouter.ai/models)",
    };
  }
  const judge = env.OPENROUTER_JUDGE_MODEL ? ` · juez ${env.OPENROUTER_JUDGE_MODEL}` : "";
  return {
    status: "ok",
    label: "OPENROUTER_API_TOKEN",
    detail: `definida · modelo ${env.OPENROUTER_MODEL}${judge}`,
  };
}

/* ---------- Despacho al cerebro (opcional) ---------- */

/**
 * 021 — `BRAIN_DISPATCH_URL` mal puesta no tumba nada: el despacho queda
 * inactivo y contesta el agente incluido, como en 1.5. Por eso es un aviso y
 * no una ✗: es justo el caso que alguien busca cuando «el cerebro no recibe
 * nada». Nunca se imprime la URL entera (puede llevar ruta con secreto).
 */
export function checkDispatch(
  source: Record<string, string | undefined>
): CheckResult {
  const config = leerConfigDespacho(source);
  const label = "BRAIN_DISPATCH_URL";
  if (config.active) {
    return {
      status: "ok",
      label,
      detail: `el CRM le despacha cada turno a ${config.host}, firmado con BOT_API_KEY; el agente incluido queda en silencio`,
    };
  }
  if (config.problem === "url") {
    return {
      status: "warn",
      label,
      detail: "no es una URL http:// o https:// válida (o lleva usuario:clave): el despacho queda INACTIVO",
      fix: "en .env: BRAIN_DISPATCH_URL=http://nea:8000/vocero/dispatch (la dirección interna de tu cerebro)",
    };
  }
  if (config.problem === "sin_llave") {
    return {
      status: "warn",
      label,
      detail: `apunta a ${config.host}, pero falta BOT_API_KEY (mínimo 16 caracteres): el despacho queda INACTIVO`,
      fix: "en .env: BOT_API_KEY=$(openssl rand -base64 32), y la misma llave en tu cerebro",
    };
  }
  return {
    status: "skip",
    label,
    detail: "no definida: contesta el agente incluido, o un cerebro que reciba el webhook por su cuenta",
  };
}

/* ---------- Salida ---------- */

const MARK: Record<CheckStatus, string> = { ok: "✓", fail: "✗", warn: "!", skip: "-" };

export function formatResult(r: CheckResult): string {
  const head = `${MARK[r.status]} ${r.label}${r.detail ? ` — ${r.detail}` : ""}`;
  return r.fix && r.status !== "ok" ? `${head}\n    → ${r.fix}` : head;
}

export function summarize(results: CheckResult[]) {
  const count = (status: CheckStatus) => results.filter((r) => r.status === status).length;
  const fail = count("fail");
  return { ok: count("ok"), fail, warn: count("warn"), skip: count("skip"), exitCode: fail > 0 ? 1 : 0 };
}

/* ---------- Cobro con Mercado Pago (opcional, 046) ---------- */

export type MercadoPagoDeps = { whoAmI?: () => Promise<{ id: number | string; site_id?: string }> };

/**
 * Con `MERCADOPAGO=on` exige el token y el secreto del webhook, y hace UNA llamada de solo lectura
 * (`GET /users/me`) para comprobar que el token sirve. Apagado: no toca nada. Jamás imprime el token.
 */
export async function checkMercadoPago(source: Record<string, string | undefined>, deps: MercadoPagoDeps = {}): Promise<CheckResult[]> {
  const on = ["on", "1", "true", "si", "sí", "yes"].includes((source.MERCADOPAGO ?? "").trim().toLowerCase());
  if (!on) {
    return [{ status: "skip", label: "MERCADOPAGO", detail: "apagado: los planes se gestionan a mano desde el panel de Super Admin", fix: "para cobrar con Mercado Pago: MERCADOPAGO=on, MP_ACCESS_TOKEN y MP_WEBHOOK_SECRET (guía en .env.example)" }];
  }
  const out: CheckResult[] = [];
  const token = source.MP_ACCESS_TOKEN?.trim();
  const secret = source.MP_WEBHOOK_SECRET?.trim();
  const placeholder = (v: string | undefined) => !v || v.startsWith(PLACEHOLDER_PREFIX);
  if (placeholder(token)) {
    out.push({ status: "fail", label: "MP_ACCESS_TOKEN", detail: "MERCADOPAGO=on pero no hay token", fix: "mercadopago.com.pe/developers → Tus integraciones → Credenciales, y ponlo en .env" });
  } else {
    out.push({ status: "ok", label: "MP_ACCESS_TOKEN", detail: "definido" });
  }
  if (placeholder(secret)) {
    out.push({ status: "fail", label: "MP_WEBHOOK_SECRET", detail: "sin la clave secreta del webhook no se acepta ningún aviso de pago", fix: "Tus integraciones → Webhooks → Clave secreta, y ponla en .env" });
  } else {
    out.push({ status: "ok", label: "MP_WEBHOOK_SECRET", detail: "definido" });
  }
  if (out.some((r) => r.status === "fail")) return out;
  try {
    const who = await (deps.whoAmI ?? (async () => (await import("@/lib/mercadopago/client")).mp.whoAmI()))();
    out.push({ status: "ok", label: "Mercado Pago", detail: `token válido · cuenta ${who.id}${who.site_id ? ` (${who.site_id})` : ""}` });
  } catch (err) {
    out.push({ status: "fail", label: "Mercado Pago", detail: `no se pudo validar el token: ${err instanceof Error ? err.message : "error"}`, fix: "revisa MP_ACCESS_TOKEN (¿de prueba o de producción?) y MP_API_BASE" });
  }
  return out;
}

/**
 * Mejora 4 — Avisos al instante de Google Calendar (`GOOGLE_CALENDAR_WATCH`). Google solo avisa a https con un
 * dominio público: si `APP_BASE_URL` no lo es, no se rompe nada (la lectura sigue cada 5 min), pero se avisa.
 */
export function checkGoogleWatch(source: Record<string, string | undefined>): CheckResult[] {
  const flag = (v: string | undefined) => ["on", "1", "true", "si", "sí", "yes"].includes((v ?? "").trim().toLowerCase());
  if (!flag(source.GOOGLE_CALENDAR_WATCH)) {
    return [{ status: "skip", label: "GOOGLE_CALENDAR_WATCH", detail: "apagado: lo ocupado en Google Calendar se lee cada 5 min" }];
  }
  const out: CheckResult[] = [];
  if (!flag(source.AGENDA)) {
    out.push({ status: "warn", label: "GOOGLE_CALENDAR_WATCH", detail: "encendido pero AGENDA está apagada: no hace nada", fix: "AGENDA=on, o quita GOOGLE_CALENDAR_WATCH" });
    return out;
  }
  const address = watchUrlOk(source.APP_BASE_URL);
  if (!address) {
    out.push({
      status: "warn",
      label: "GOOGLE_CALENDAR_WATCH",
      detail: `APP_BASE_URL (${source.APP_BASE_URL ?? "sin definir"}) no es https con un dominio público: Google no puede avisar y se seguirá leyendo cada 5 min`,
      fix: "pon APP_BASE_URL=https://tu-dominio (con certificado válido: Caddy o Coolify lo dan)",
    });
    return out;
  }
  out.push({ status: "ok", label: "GOOGLE_CALENDAR_WATCH", detail: `Google avisará a ${address}` });
  return out;
}

/**
 * Firma de los webhooks de Meta (WhatsApp, Instagram, Messenger). Sin `META_APP_SECRET` el webhook solo lo protege
 * el token de la URL: quien lo conozca puede enviar avisos falsos (y el agente contestar de verdad). Con el App
 * Secret, cada aviso se comprueba con la firma de Meta. Varias apps de Meta: sus secretos separados por comas.
 */
export function checkWebhookSignature(source: Record<string, string | undefined>): CheckResult {
  const secrets = appSecretsOf(source.META_APP_SECRET).filter((s) => !hasPlaceholder(s));
  if (secrets.length === 0) {
    return {
      status: "warn",
      label: "META_APP_SECRET",
      detail: "sin firma: el webhook solo lo protege el token de la URL",
      fix: "pega el App Secret de tu app de Meta (developers.facebook.com → tu app → Configuración → Básica → Secreto de la app) en META_APP_SECRET; si los negocios llegan por varias apps, sus secretos separados por comas",
    };
  }
  return {
    status: "ok",
    label: "META_APP_SECRET",
    detail: secrets.length === 1 ? "cada aviso se comprueba con la firma de Meta" : `firma comprobada con ${secrets.length} apps de Meta`,
  };
}
