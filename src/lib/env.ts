import { z } from "zod";

/**
 * Validación central del entorno.
 *
 * Lazy + memoizada: se evalúa en el primer uso en runtime, nunca al importar.
 * Durante `next build` no hay secretos (la imagen se construye sin ellos), así
 * que en esa fase se aceptan placeholders — los valores reales llegan al boot.
 */

export const envSchema = z.object({
  APP_BASE_URL: z.string().url(),
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(16),
  ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, {
      message:
        "ENCRYPTION_KEY debe ser 32 bytes en base64 (genera con: openssl rand -base64 32)",
    }),
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(8),
  META_APP_SECRET: z.string().optional(),
  META_GRAPH_API_VERSION: z.string().default("v25.0"),
  META_GRAPH_BASE_URL: z.string().url().default("https://graph.facebook.com"),
  OPENROUTER_API_TOKEN: z.string().optional(),
  OPENROUTER_BASE_URL: z.string().url().default("https://openrouter.ai/api"),
  OPENROUTER_MODEL: z.string().optional(),
  OPENROUTER_JUDGE_MODEL: z.string().optional(),
  // 014/017: canales encendidos, separados por coma. WhatsApp siempre esta on.
  // Ej.: CHANNELS=whatsapp,instagram,messenger. Sin ella, la instancia es solo
  // WhatsApp y las superficies de los demas canales responden 404.
  CHANNELS: z.string().optional(),
  // 015: motor de agenda. Apagado por defecto — sin el, toda la superficie de
  // agenda responde 404 y la UI no la menciona. Ej.: AGENDA=on
  AGENDA: z.string().optional(),
  // 049: análisis de conversaciones reales (Laboratorio → Analizar conversaciones). Apagado por defecto: manda texto
  // anonimizado de chats al proveedor de IA, así que no existe para nadie (pantalla y rutas en 404) hasta encenderlo.
  // Ej.: ANALISIS_CONVERSACIONES=on
  ANALISIS_CONVERSACIONES: z.string().optional(),
  // Monedas (IA y WhatsApp): la bolsa, el libro de movimientos y la medición de consumo. Apagado por defecto
  // (ADR-001): sin esta variable no se mide, no se descuenta ni se corta nada, y todo funciona como siempre.
  // Encendido, el corte se activa por organización (`credit_account.cut_enabled`): empieza en modo sombra.
  // Ej.: CREDITS=on
  CREDITS: z.string().optional(),
  // Módulo SALON (barberías, salones, manicure): catálogo de servicios y
  // combos, equipo con comisiones, caja y agenda por sillas. Apagado por
  // defecto — sin él toda su superficie responde 404 y la UI no lo menciona.
  // Ej.: SALON=on (la agenda por sillas necesita además AGENDA=on)
  SALON: z.string().optional(),
  // Automatizaciones: el worker que ejecuta los flujos de `automation_queue` (mensajes y esperas
  // programados). Apagado por defecto — sin él no arranca y la cola no se toca. Ej.: AUTOMATIONS=on
  AUTOMATIONS: z.string().optional(),
  // Automatizaciones, Paso 3: el bloque «Código JavaScript» (código del cliente en un sandbox WASM, sin red ni acceso a
  // datos). Bandera de plataforma APARTE y apagada por defecto. Se lee de process.env directo (server/automation/flag.ts).
  // Ej.: AUTOMATION_CODE_JS=on
  AUTOMATION_CODE_JS: z.string().optional(),
  // Medios: video de hasta 250 MB (MP4 y MOV) para optimizarlo a WhatsApp. Apagada por defecto; se lee de process.env directo
  // (server/medios/flag.ts). Ej.: MEDIA_VIDEO_OPTIMIZE=on
  MEDIA_VIDEO_OPTIMIZE: z.string().optional(),
  // Optimización de video (todas opcionales; se leen de process.env en server/medios/optimizar/binarios.ts):
  // FFMPEG_PATH / FFPROBE_PATH (por defecto «ffmpeg» / «ffprobe» del PATH), MEDIA_OPTIMIZE_MAX_SECONDS (duración máxima, 180),
  // MEDIA_OPTIMIZE_THREADS (hilos de ffmpeg, 2).
  FFMPEG_PATH: z.string().optional(),
  FFPROBE_PATH: z.string().optional(),
  MEDIA_OPTIMIZE_MAX_SECONDS: z.string().optional(),
  MEDIA_OPTIMIZE_THREADS: z.string().optional(),
  // Correo saliente (opcional): solo para restablecer la contraseña con un
  // código. Apuntan al servidor SMTP del propio negocio; sin SMTP_HOST y
  // SMTP_FROM la función se apaga y lo demás funciona igual. Se leen de
  // process.env directo (server/email/config.ts), aquí solo se documentan.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().optional(),
  SMTP_SECURE: z.string().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  // reCAPTCHA v3 (invisible, por puntuación) en inicio de sesión, restablecer contraseña y
  // alta de equipo. Opcional: sin las dos claves queda apagado. La pública se
  // incrusta AL CONSTRUIR (NEXT_PUBLIC_*): en el hosting debe ir también como
  // variable de build. Se leen de process.env directo (server/auth/captcha.ts).
  NEXT_PUBLIC_RECAPTCHA_SITE_KEY: z.string().optional(),
  RECAPTCHA_SECRET_KEY: z.string().optional(),
  RECAPTCHA_MIN_SCORE: z.string().optional(),
  // Solo para el self-test: apunta la verificación a un Google falso. En producción se usa el real.
  RECAPTCHA_VERIFY_URL: z.string().optional(),
  // 016: atribucion de anuncios y reporte a la Conversions API de Meta.
  // Apagada por defecto: sin ella no se captura de que anuncio vino una
  // conversacion, no se le reporta nada a Meta y la superficie da 404.
  // Ej.: ATRIBUCION=on
  ATRIBUCION: z.string().optional(),
  // 045: cumplimiento de la suscripción SaaS. Apagado por defecto: sin él solo se MUESTRA el estado de la
  // prueba. Encendido (SAAS_ENFORCE=true), una organización con la prueba vencida, suspendida o cancelada ve
  // /suscripcion-inactiva y su API responde 403 SUBSCRIPTION_INACTIVE (los mensajes entrantes se siguen guardando).
  // Enciéndelo SOLO en la instancia SaaS multi-negocio, nunca en una instalación propia sin plan asignado.
  SAAS_ENFORCE: z.string().optional(),
  // 046: cobro automatico con Mercado Pago (conector opcional de la plataforma, apagado por defecto).
  // Se leen en src/lib/mercadopago/config.ts; aqui solo se declaran para que `pnpm doctor` las vea.
  MERCADOPAGO: z.string().optional(),
  MP_ACCESS_TOKEN: z.string().optional(),
  MP_WEBHOOK_SECRET: z.string().optional(),
  MP_API_BASE: z.string().optional(),
  // Monedas 5.4 — recargas con Culqi. Se leen en src/lib/culqi/config.ts. Apagado por defecto (CULQI=on para encender).
  // Cómo pedir una recarga a mano (https, http o mailto) mientras CULQI esté apagado. Ver src/lib/credits-badge.ts.
  CREDITS_CONTACT_URL: z.string().optional(),
  CULQI: z.string().optional(),
  CULQI_SECRET_KEY: z.string().optional(),
  CULQI_PUBLIC_KEY: z.string().optional(),
  CULQI_WEBHOOK_SECRET: z.string().optional(),
  CULQI_API_BASE: z.string().optional(),
  // Se lee al CONSTRUIR (next.config.ts): con "on" la política de seguridad deja cargar el checkout de Culqi.
  NEXT_PUBLIC_CULQI: z.string().optional(),
  PAYMENT_GRACE_DAYS: z.string().optional(),
  // 048: almacenamiento de Medios en Cloudflare R2 (conector opcional, apagado por defecto: sin el, el disco local).
  // Se leen SOLO en src/server/storage/config.ts; aqui se declaran para que `pnpm doctor` las vea.
  R2_STORAGE: z.string().optional(),
  // Copia local (MEDIA_DIR) de las miniaturas de anuncios de Meta. Apagado por defecto. Se lee en src/server/attribution/creativo.ts.
  AD_CREATIVE_LOCAL_COPY: z.string().optional(),
  R2_ENDPOINT: z.string().optional(),
  R2_BUCKET_NAME: z.string().optional(),
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  // 015: bases de los conectores. Solo se sobreescriben para apuntar a los
  // mocks en el self-test; en producción se usan las reales.
  ZOOM_BASE_URL: z.string().url().default("https://api.zoom.us/v2"),
  ZOOM_OAUTH_BASE_URL: z.string().url().default("https://zoom.us"),
  GOOGLE_CAL_BASE_URL: z
    .string()
    .url()
    .default("https://www.googleapis.com/calendar/v3"),
  GOOGLE_OAUTH_BASE_URL: z.string().url().default("https://oauth2.googleapis.com"),
  // Paso 3: la pantalla de permisos de Google (solo se sobreescribe para el mock del self-test).
  GOOGLE_ACCOUNTS_BASE_URL: z.string().url().default("https://accounts.google.com"),
  // Paso 3: la app OAuth de la INSTANCIA para «Conectar con Google» con un clic. Opcionales: sin ellas,
  // Ajustes → Agenda solo ofrece el modo Avanzado (pegar las credenciales de la app propia del negocio).
  // URI de redirección a registrar en Google Cloud: ${APP_BASE_URL}/api/settings/google/oauth/callback
  GOOGLE_OAUTH_CLIENT_ID: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional(),
  // Mejora 2: pedir además `calendar.calendarlist.readonly` para elegir en qué calendario publicar y cuáles
  // leer como ocupado. APAGADA por defecto: enciéndela (GOOGLE_CALENDAR_LIST=on) solo cuando Google haya
  // aprobado ese permiso en la pantalla de consentimiento de la app de la instancia.
  GOOGLE_CALENDAR_LIST: z.string().optional(),
  // Mejora 3: cada profesional conecta SU Google Calendar (solo lectura, `calendar.events.readonly`) con un
  // enlace de 24 h; lo ocupado ahí bloquea solo a esa persona. APAGADA por defecto. Exige AGENDA, SALON, la
  // app OAuth de la instancia y registrar en Google Cloud la URI
  //   ${APP_BASE_URL}/api/calendar-invite/oauth/callback
  GOOGLE_STAFF_CALENDARS: z.string().optional(),
  // Mejora 4: avisos al instante (`events.watch`) de los calendarios que se leen como ocupado. APAGADA por
  // defecto. Exige AGENDA y que APP_BASE_URL sea https con un dominio público (Google solo avisa a https con
  // certificado válido): sin eso, la lectura sigue cada 5 min. Aviso en ${APP_BASE_URL}/api/webhooks/google-calendar
  GOOGLE_CALENDAR_WATCH: z.string().optional(),
  ALLOW_SIGNUP: z.string().optional(),
  AGENT_COALESCE_MS: z.coerce.number().int().min(0).default(6000),
  // 0106 — Respaldo del ritmo del agente cuando el negocio no lo fijó (Ajustes del agente). Pausa entre los
  // mensajes de una respuesta partida (ms) y «escribiendo…» (true/1/on). Por defecto: sin pausa ni indicador.
  AGENT_PART_PAUSE_MS: z.coerce.number().int().min(0).max(5000).default(0),
  AGENT_TYPING_INDICATOR: z.string().optional(),
  /** D5 — Tope de tokens de SALIDA por llamada del agente (0 = sin tope). Una respuesta cortada por el tope se descarta, nunca se entrega. */
  AGENT_MAX_TOKENS: z.coerce.number().int().min(0).max(32_000).default(800),
  /** D5 — Tope de mensajes de la IA por conversación y hora (0 = sin tope). Frena bucles entre bots. */
  AGENT_MAX_REPLIES_PER_HOUR: z.coerce.number().int().min(0).max(1000).default(30),
  WA_MOCK_ENABLED: z.string().optional(),
  // API key de un cerebro externo que conduzca la conversación por /api/bot/*.
  // Sin ella, toda esa superficie responde 401.
  BOT_API_KEY: z.string().optional(),
  // «Quién responde a tus clientes»: el /health del cerebro externo (Nea),
  // consultado desde el servidor. Ej.: http://nea:8000/health (alias de la
  // red de Coolify). Sin ella, la tarjeta del Agente no pregunta a nadie.
  // No se valida aquí a propósito: es opcional y solo de diagnóstico, y con
  // `.url()` un valor mal escrito tumbaba el CRM entero (el entorno no
  // validaba y todo respondía 503). La tarjeta la marca como problema de
  // configuración y lo demás sigue funcionando (server/bot/status.ts).
  BRAIN_HEALTH_URL: z.string().optional(),
  // 021: a dónde le despacha el CRM cada turno al cerebro externo. Ej.:
  // http://nea:8000/vocero/dispatch. Con ella y `BOT_API_KEY`, el agente
  // incluido deja de contestar: contesta el cerebro. Tampoco se valida aquí,
  // por lo mismo que la de arriba: mal escrita, el despacho queda inactivo y
  // la tarjeta lo dice (server/brains/config.ts).
  BRAIN_DISPATCH_URL: z.string().optional(),
  // 008: volumen local de adjuntos (constitución II: sin S3/R2).
  MEDIA_DIR: z.string().default("./.dev-media"),
  NODE_ENV: z.string().default("development"),
});

export type Env = z.infer<typeof envSchema>;

const BUILD_PLACEHOLDERS: Record<string, string> = {
  APP_BASE_URL: "http://localhost:3000",
  DATABASE_URL: "postgresql://build:build@localhost:5432/build",
  BETTER_AUTH_SECRET: "placeholder-build-secret",
  ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  META_WEBHOOK_VERIFY_TOKEN: "placeholder-verify-token",
};

let cached: Env | null = null;

/**
 * Valida un entorno contra el esquema SIN lanzar ni cachear. Es lo que usa
 * `getEnv()` y también `pnpm doctor` (scripts/doctor.ts): un solo esquema y
 * una sola regla para los strings vacíos, que cuentan como ausentes porque
 * los compose/paneles suelen inyectar VAR="" para opcionales y eso debe
 * activar los defaults.
 */
export function safeParseEnv(source: Record<string, string | undefined>) {
  return envSchema.safeParse(stripEmpty(source));
}

export function getEnv(): Env {
  if (cached) return cached;
  const isBuild = process.env.NEXT_PHASE === "phase-production-build";
  const source = isBuild
    ? { ...BUILD_PLACEHOLDERS, ...stripEmpty(process.env) }
    : process.env;
  const parsed = safeParseEnv(source);
  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("\n  ");
    throw new Error(
      `Variables de entorno inválidas o faltantes:\n  ${missing}\n` +
        "Revisa .env.example para la guía de cada variable."
    );
  }
  cached = parsed.data;
  return cached;
}

function stripEmpty(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && v !== "") out[k] = v;
  }
  return out;
}

/** true si el entorno de pruebas interno (mocks) está habilitado y NO es producción. */
export function isMockEnabled(): boolean {
  return (
    process.env.WA_MOCK_ENABLED === "true" &&
    process.env.NODE_ENV !== "production"
  );
}

/**
 * true si el ENTORNO trae proveedor de IA (`OPENROUTER_API_TOKEN` presente y
 * no vacío). Es solo el respaldo: lo que decide si una organización tiene IA
 * es `isAiConfiguredFor()` en `lib/ai/provider.ts`, que mira primero lo
 * guardado en Ajustes → IA.
 */
export function isAiConfiguredByEnv(): boolean {
  const token = process.env.OPENROUTER_API_TOKEN;
  return typeof token === "string" && token.trim().length > 0;
}
