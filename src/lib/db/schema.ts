import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import type { EventQuestion, FormAnswerItem } from "@/lib/event-form";

/**
 * Tiempo: todas las columnas son `timestamp without time zone` y el marco es
 * UTC. Drizzle lo respeta en ambas direcciones; `now()` de los `defaultNow()`
 * solo lo respeta porque la conexión fija `TimeZone: "UTC"`
 * (ver src/lib/db/index.ts). No cambies una columna a `timestamptz` de forma
 * aislada: al leerla Drizzle seguiría añadiéndole "+0000" salvo que también
 * lleve `{ withTimezone: true }`.
 */

/* ============================================================
 * Auth (Better Auth + plugin organization)
 * ============================================================ */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  /** Verificación en dos pasos por correo: al iniciar sesión se pide un código de 6 dígitos. */
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  /**
   * Códigos de respaldo del 2FA, por si el correo falla: un arreglo JSON con el HMAC
   * de cada código (nunca el código). Cada uno vale una sola vez; al usarlo se quita.
   */
  twoFactorBackupCodes: text("two_factor_backup_codes"),
  /**
   * 045 — Operador de la PLATAFORMA (no de un negocio): ve el panel `/super-admin`. Better Auth no declara
   * este campo, así que NINGUNA de sus rutas puede escribirlo (no hay auto-promoción por HTTP): solo se
   * concede por backend (`pnpm superadmin grant`). Se lee de la base en cada petición, nunca de la sesión.
   */
  isSuperAdmin: boolean("is_super_admin").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  activeOrganizationId: text("active_organization_id"),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at"),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const organization = pgTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").unique(),
  logo: text("logo"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  metadata: text("metadata"),
});

export const member = pgTable("member", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  /** Cuenta deshabilitada por el propietario: conserva todo, pero no puede entrar (`resolveMembership`). */
  disabledAt: timestamp("disabled_at"),
});

export const invitation = pgTable("invitation", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role"),
  status: text("status").notNull().default("pending"),
  expiresAt: timestamp("expires_at").notNull(),
  inviterId: text("inviter_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});


/* ============================================================
 * Barberías, salones y manicure (módulo SALON)
 *
 * Catálogo (servicios y ofertas), equipo (staff, comisiones, horarios) y caja
 * (ventas). Dinero SIEMPRE en centavos enteros. Las tablas se crean igual en
 * toda instancia —unas tablas vacías son inertes—; lo que enciende la UI y la
 * API es la bandera `SALON` (src/server/business/flag.ts).
 * ============================================================ */

// Servicios individuales (Corte, Barba, Mascarilla, etc.)
export const service = pgTable(
  "service",
  {
    id: text("id").primaryKey(), // prefix: 'srv'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    /** Precio de lista. Con `priceMode = variable` es solo una referencia (puede ser 0): el monto se escribe al vender. */
    priceCents: integer("price_cents").notNull(), // en centavos (ej: 2500 = S/ 25.00)
    /** `fixed`: el precio sale del catálogo. `variable`: se cobra el monto que se escriba en la venta (el agente dice «a consultar»). */
    priceMode: text("price_mode", { enum: ["fixed", "variable"] }).notNull().default("fixed"),
    /** Opcional: sin duración definida (`null`) la agenda usa su franja estándar (`slotMinutes`). */
    durationMinutes: integer("duration_minutes"),
    /** 0127 — Categoría libre («Corte», «Barba»…) con la que la Página de negocio agrupa los servicios. `null` = sin categoría. */
    category: text("category"),
    photoUrl: text("photo_url"), // Sin uso (queda por compatibilidad): la imagen vive en `imageMediaId`
    /** Imagen elegida de la biblioteca (Medios). Si el medio se borra, queda sin imagen. */
    imageMediaId: text("image_media_id").references(() => mediaLibraryItem.id, {
      onDelete: "set null",
    }),
    /** Porcentaje de comisión por defecto para este servicio (0-100) */
    defaultCommissionPercentage: integer("default_commission_percentage"),
    active: boolean("active").notNull().default(true),
    /**
     * El servicio «Otro» de la organización: un cobro a criterio cuyo monto se
     * escribe al vender (un tinte, un diseño). Existe uno por organización, lo
     * crea la primera venta y NUNCA aparece en el catálogo.
     */
    isOther: boolean("is_other").notNull().default(false),
    /**
     * 0104 — Eliminado CON historial (ventas, ítems o citas): queda ARCHIVADO en vez de borrarse, porque las
     * ventas lo referencian. Archivado = `deleted_at` no nulo (y `active = false`): no sale en el catálogo ni
     * en ningún selector, no se vende ni se agenda de nuevo, y en el historial se muestra «Servicio sin
     * nombre». El nombre original se conserva aquí solo para auditoría. Montos y comisiones no cambian.
     */
    deletedAt: timestamp("deleted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("service_org_idx").on(t.organizationId, t.active),
    // 0106 — Destino de las claves compuestas `(organization_id, service_id)`: la base misma impide enlazar algo de
    // otro negocio (la galería). `id` ya es único, así que nunca choca con datos existentes.
    uniqueIndex("service_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("service_org_other_uq").on(t.organizationId).where(sql`${t.isOther}`),
    check("service_price_nonneg", sql`${t.priceCents} >= 0`),
    check("service_price_mode", sql`${t.priceMode} in ('fixed', 'variable')`),
    check("service_duration_pos", sql`${t.durationMinutes} > 0`),
    check(
      "service_commission_pct",
      sql`${t.defaultCommissionPercentage} is null or ${t.defaultCommissionPercentage} between 0 and 100`
    ),
  ]
);

/**
 * 0128 — Color de una categoría de servicio en la agenda (Citas). La categoría es un texto libre del servicio
 * (`service.category`); aquí vive su color, unido por `name_key` (el nombre sin mayúsculas ni espacios de más).
 * Una categoría sin fila, o un servicio sin categoría, se pinta con el neutro. Solo cambia la PRESENTACIÓN.
 */
export const serviceCategoryColor = pgTable(
  "service_category_color",
  {
    id: text("id").primaryKey(), // prefix: 'scc'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Cómo la escribió quien la puso por última vez («Corte»). */
    name: text("name").notNull(),
    /** `name` en minúsculas y con espacios simples: la llave con la que se une a `service.category`. */
    nameKey: text("name_key").notNull(),
    /** `#RRGGBB`. */
    colorHex: text("color_hex").notNull(),
    colorMode: text("color_mode", { enum: ["auto", "solid", "soft"] })
      .notNull()
      .default("soft"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("service_category_color_org_key_uq").on(t.organizationId, t.nameKey),
    check("service_category_color_hex", sql`${t.colorHex} ~ '^#[0-9A-F]{6}$'`),
    check("service_category_color_mode", sql`${t.colorMode} in ('auto', 'solid', 'soft')`),
  ]
);

// Combos/Ofertas para Publicidad Pagada
export const combo = pgTable(
  "combo",
  {
    id: text("id").primaryKey(), // prefix: 'cmb'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(), // ej: "Oferta Fresh"
    description: text("description").notNull(), // "Incluye corte, mascarilla, masajes..."
    priceCents: integer("price_cents").notNull(),
    /** Opcional: sin duración definida (`null`) la agenda usa su franja estándar (`slotMinutes`). */
    durationMinutes: integer("duration_minutes"),
    /**
     * Palabra clave para enganchar con anuncios de Meta/TikTok (ej: "COMBO_FRESH").
     * Se guarda normalizada (MAYÚSCULAS, sin espacios) y es única por negocio.
     */
    keywordTrigger: text("keyword_trigger"),
    /** Imagen elegida de la biblioteca (Medios). Si el medio se borra, queda sin imagen. */
    imageMediaId: text("image_media_id").references(() => mediaLibraryItem.id, {
      onDelete: "set null",
    }),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("combo_org_idx").on(t.organizationId, t.active),
    // 0106 — Igual que `service_org_id_uq`: destino de la clave compuesta de `combo_media`.
    uniqueIndex("combo_org_id_uq").on(t.organizationId, t.id),
    uniqueIndex("combo_org_keyword_uq")
      .on(t.organizationId, t.keywordTrigger)
      .where(sql`${t.keywordTrigger} is not null`),
    check("combo_price_nonneg", sql`${t.priceCents} >= 0`),
    check("combo_duration_pos", sql`${t.durationMinutes} > 0`),
  ]
);

/**
 * Servicios que INCLUYE una oferta (opcional: una oferta puede no tener ninguno y valer por sí sola). Es solo
 * descriptivo y de apoyo para armar la oferta: el precio y la duración de la oferta siguen siendo los suyos.
 */
export const comboService = pgTable(
  "combo_service",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    comboId: text("combo_id")
      .notNull()
      .references(() => combo.id, { onDelete: "cascade" }),
    serviceId: text("service_id")
      .notNull()
      .references(() => service.id, { onDelete: "cascade" }),
    sortOrder: smallint("sort_order").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.comboId, t.serviceId] }),
    index("combo_service_org_idx").on(t.organizationId),
    index("combo_service_service_idx").on(t.serviceId),
  ]
);

// Integrantes del equipo (Barberos, Esteticistas, Manicuristas)
export const staff = pgTable(
  "staff",
  {
    id: text("id").primaryKey(), // prefix: 'stf'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    phone: text("phone"),
    active: boolean("active").notNull().default(true),
    /**
     * ¿Cuenta para los cupos de la agenda? Apagado, el profesional sigue activo (ventas, comisiones, tablero)
     * pero ni la IA ni el bot lo eligen y no suma capacidad. El operador aún puede asignárselo a mano.
     */
    acceptsBookings: boolean("accepts_bookings").notNull().default(true),
    /** Porcentaje global de comisión si aplica para todo (ej: 50%) */
    globalCommissionPercentage: integer("global_commission_percentage"),
    /** Foto elegida de la biblioteca (Medios). Si el medio se borra, queda sin foto. */
    imageMediaId: text("image_media_id").references(() => mediaLibraryItem.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("staff_org_idx").on(t.organizationId, t.active),
    check(
      "staff_commission_pct",
      sql`${t.globalCommissionPercentage} is null or ${t.globalCommissionPercentage} between 0 and 100`
    ),
  ]
);

// Comisiones personalizadas por barbero/servicio
export const staffServiceCommission = pgTable(
  "staff_service_commission",
  {
    id: text("id").primaryKey(), // prefix: 'ssc'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    serviceId: text("service_id")
      .notNull()
      .references(() => service.id, { onDelete: "cascade" }),
    percentage: integer("percentage").notNull(), // Porcentaje específico para este barbero en este servicio
  },
  (t) => [
    uniqueIndex("staff_service_commission_uq").on(t.staffId, t.serviceId),
    index("staff_service_commission_org_idx").on(t.organizationId),
    check("staff_service_commission_pct", sql`${t.percentage} between 0 and 100`),
  ]
);

/**
 * Qué profesionales dan un servicio. SIN filas = lo da TODO el equipo (el valor
 * por defecto); con filas, solo los listados. «Todos» no se guarda como una fila
 * por profesional a propósito: un profesional nuevo debe poder dar lo que dan
 * todos sin que alguien tenga que acordarse de marcarlo.
 */
export const serviceStaff = pgTable(
  "service_staff",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    serviceId: text("service_id")
      .notNull()
      .references(() => service.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.serviceId, t.staffId] }),
    index("service_staff_org_idx").on(t.organizationId),
    index("service_staff_staff_idx").on(t.staffId),
  ]
);

/** Igual que `service_staff`, para las ofertas: sin filas = todo el equipo. */
export const comboStaff = pgTable(
  "combo_staff",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    comboId: text("combo_id")
      .notNull()
      .references(() => combo.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.comboId, t.staffId] }),
    index("combo_staff_org_idx").on(t.organizationId),
    index("combo_staff_staff_idx").on(t.staffId),
  ]
);

// Horario semanal / días libres por barbero. Sin fila para un día = sigue el
// horario del negocio (Ajustes → Agenda).
export const staffSchedule = pgTable(
  "staff_schedule",
  {
    id: text("id").primaryKey(), // prefix: 'sch'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    dayOfWeek: integer("day_of_week").notNull(), // 0=Domingo, 1=Lunes, ...
    startTime: text("start_time").notNull(), // "10:00"
    endTime: text("end_time").notNull(), // "20:00"
    isOff: boolean("is_off").notNull().default(false), // Días libres
  },
  (t) => [
    uniqueIndex("staff_schedule_staff_day_uq").on(t.staffId, t.dayOfWeek),
    index("staff_schedule_org_idx").on(t.organizationId),
    check("staff_schedule_day", sql`${t.dayOfWeek} between 0 and 6`),
  ]
);

// Ventas de caja. Es un registro FINANCIERO: sobrevive a que se borre el
// contacto (el nombre queda en `customer_name`) y no se borra con el
// servicio/combo/barbero (esos se desactivan).
export const serviceSale = pgTable(
  "service_sale",
  {
    id: text("id").primaryKey(), // prefix: 'sls'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    bookingId: text("booking_id").references(() => booking.id, { onDelete: "set null" }), // Si nació de una cita
    contactId: text("contact_id").references(() => contact.id, { onDelete: "set null" }),
    /** Nombre del cliente al cobrar: el historial no cambia si se renombra o borra el contacto. */
    customerName: text("customer_name").notNull(),
    /** Quién atendió. `null` = venta sin profesional (negocio sin equipo): sin comisión, todo es del negocio. */
    staffId: text("staff_id").references(() => staff.id),
    serviceId: text("service_id").references(() => service.id),
    comboId: text("combo_id").references(() => combo.id),
    amountCents: integer("amount_cents").notNull(), // Precio real cobrado
    /** Cálculo automático del pago al barbero en el momento de la atención */
    staffCommissionCents: integer("staff_commission_cents").notNull(),
    businessNetCents: integer("business_net_cents").notNull(), // Lo que le queda a la barbería
    paymentMethod: text("payment_method", {
      enum: ["efectivo", "yape_plin", "tarjeta", "otro"],
    }).notNull(),
    /** Se aplicó el descuento de cumpleaños: sostiene «una vez por año» por cliente. */
    birthdayDiscount: boolean("birthday_discount").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("service_sale_org_when_idx").on(t.organizationId, t.createdAt),
    // Una cita se cobra una sola vez: la base lo garantiza, no el botón.
    uniqueIndex("service_sale_booking_uq")
      .on(t.bookingId)
      .where(sql`${t.bookingId} is not null`),
    index("service_sale_org_staff_idx").on(t.organizationId, t.staffId, t.createdAt),
    check("service_sale_amount_nonneg", sql`${t.amountCents} >= 0`),
    check(
      "service_sale_split",
      sql`${t.staffCommissionCents} + ${t.businessNetCents} = ${t.amountCents}`
    ),
    // O es un servicio o es un combo; nunca ninguno ni los dos.
    check("service_sale_one_item", sql`num_nonnulls(${t.serviceId}, ${t.comboId}) = 1`),
  ]
);

/**
 * Los ítems de una venta (el «carrito»): una venta puede llevar varios servicios
 * u ofertas. `amount_cents` es lo que le toca a cada ítem del total cobrado (si
 * se editó el monto, se reparte proporcional al precio de lista), así la suma de
 * los ítems siempre es el monto de la venta y el desglose por servicio es exacto.
 * La fila de `service_sale` conserva como principal el primer ítem.
 */
export const serviceSaleItem = pgTable(
  "service_sale_item",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    saleId: text("sale_id")
      .notNull()
      .references(() => serviceSale.id, { onDelete: "cascade" }),
    serviceId: text("service_id").references(() => service.id),
    comboId: text("combo_id").references(() => combo.id),
    amountCents: integer("amount_cents").notNull(),
    position: integer("position").notNull().default(0),
    /** Solo en «Otro»: qué fue en concreto (p. ej. «Peinado para evento»). */
    note: text("note"),
  },
  (t) => [
    index("service_sale_item_org_idx").on(t.organizationId),
    index("service_sale_item_sale_idx").on(t.saleId),
    check("service_sale_item_amount_nonneg", sql`${t.amountCents} >= 0`),
    check("service_sale_item_one", sql`num_nonnulls(${t.serviceId}, ${t.comboId}) = 1`),
  ]
);

/**
 * Auditoría de la fecha de una venta. Cada corrección deja una fila: cuándo se
 * hizo, la fecha que tenía antes, la nueva y quién la hizo. Solo se inserta (la
 * app no tiene ninguna ruta que la edite o la borre) y NO lleva clave foránea a
 * la venta a propósito: si la venta se anula, el rastro del cambio se conserva.
 */
export const serviceSaleDateChange = pgTable(
  "service_sale_date_change",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    saleId: text("sale_id").notNull(),
    /** Instante de la venta antes y después del cambio (UTC). */
    previousAt: timestamp("previous_at").notNull(),
    newAt: timestamp("new_at").notNull(),
    changedAt: timestamp("changed_at").notNull().defaultNow(),
    changedByUserId: text("changed_by_user_id").notNull(),
    /** Nombre y correo de quien lo hizo, tal como eran en ese momento. */
    changedByLabel: text("changed_by_label").notNull(),
  },
  (t) => [
    index("service_sale_date_change_org_idx").on(t.organizationId, t.changedAt),
    index("service_sale_date_change_sale_idx").on(t.saleId),
  ]
);

/**
 * Auditoría de la edición de una venta (ítems, profesional y monto). Cada
 * corrección deja una fila con la venta TAL COMO ERA y TAL COMO QUEDÓ, quién la
 * hizo y cuándo. Solo se inserta y, como la de fechas, NO lleva clave foránea a
 * la venta: si se anula, el rastro se conserva.
 */
export const serviceSaleEdit = pgTable(
  "service_sale_edit",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    saleId: text("sale_id").notNull(),
    changedAt: timestamp("changed_at").notNull().defaultNow(),
    changedByUserId: text("changed_by_user_id").notNull(),
    /** Nombre y correo de quien lo hizo, tal como eran en ese momento. */
    changedByLabel: text("changed_by_label").notNull(),
    /** Foto de la venta antes y después: profesional, monto, comisión e ítems. */
    before: jsonb("before").notNull(),
    after: jsonb("after").notNull(),
  },
  (t) => [
    index("service_sale_edit_org_idx").on(t.organizationId, t.changedAt),
    index("service_sale_edit_sale_idx").on(t.saleId),
  ]
);


/* ============================================================
 * Módulo de Egresos y Gastos Operativos (Módulo SALON / Finanzas)
 * ============================================================ */

/**
 * Registro detallado de cada gasto, compra o entrega de herramientas/insumos
 */
export const expenseItem = pgTable(
  "expense_item",
  {
    id: text("id").primaryKey(), // prefix: 'exi'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),

    // Identificador si es un gasto fijo (Alquiler, Luz, etc.) o variable/insumo
    isFixed: boolean("is_fixed").notNull().default(false),

    name: text("name").notNull(), // Ej: "Cuchillas de afeitar", "Recibo de Luz", "Alquiler Local"
    // Detalle de la compra, solo de referencia (opcional; un gasto fijo no lo lleva): cuántos
    // paquetes/bultos (o unidades sueltas) y cuántas unidades trae cada paquete.
    quantity: integer("quantity"),
    presentation: text("presentation"), // 'units' | 'package' | 'measure' | 'service'
    unitsPerPackage: integer("units_per_package"), // solo en 'package'; null en el resto
    measureUnit: text("measure_unit"), // solo en 'measure': 'l' | 'ml' | 'kg' | 'g'
    totalPriceCents: integer("total_price_cents").notNull(), // Lo realmente pagado (no se multiplica por la cantidad)
    
    notes: text("notes"), // Notas adicionales o detalle
    expenseDate: timestamp("expense_date").notNull().defaultNow(), // Fecha del gasto
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("expense_item_org_date_idx").on(t.organizationId, t.expenseDate),
    check("expense_item_qty_pos", sql`${t.quantity} > 0`),
    check("expense_item_units_pos", sql`${t.unitsPerPackage} > 0`),
    check("expense_item_total_price_nonneg", sql`${t.totalPriceCents} >= 0`),
  ]
);

/**
 * Nombres que el negocio ocultó de las sugerencias del formulario de Gastos. No borra ningún
 * gasto: solo limpia la lista. Se guarda la llave en minúsculas por tipo (fijo / variable).
 * Volver a registrar un gasto con ese nombre lo hace reaparecer.
 */
export const expenseNameHidden = pgTable(
  "expense_name_hidden",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    isFixed: boolean("is_fixed").notNull(),
    nameKey: text("name_key").notNull(), // lower(trim(name))
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.isFixed, t.nameKey] })]
);

/**
 * Gasto FIJO que se repite: la plantilla. Cada mes vigente se materializa como un `expense_item` normal (así Gastos,
 * Panel, Resultados y Caja lo leen sin cambios); aquí solo vive la regla. `start_month` / `end_month` son `AAAA-MM`
 * del negocio; `end_month` vacío = continuo hasta detenerlo. Detener fija el fin en el mes en curso y nunca toca
 * filas ya creadas.
 */
export const expenseRecurrence = pgTable(
  "expense_recurrence",
  {
    id: text("id").primaryKey(), // prefix: 'exr'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    totalPriceCents: integer("total_price_cents").notNull(),
    notes: text("notes"),
    /** Día del mes del gasto (1-31); en un mes más corto cae en su último día. */
    dayOfMonth: smallint("day_of_month").notNull(),
    startMonth: text("start_month").notNull(),
    endMonth: text("end_month"),
    stoppedAt: timestamp("stopped_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("expense_recurrence_org_id_uq").on(t.organizationId, t.id),
    index("expense_recurrence_org_idx").on(t.organizationId, t.endMonth),
    check("expense_recurrence_price_ck", sql`${t.totalPriceCents} >= 0`),
    check("expense_recurrence_day_ck", sql`${t.dayOfMonth} between 1 and 31`),
    check("expense_recurrence_start_ck", sql`${t.startMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      "expense_recurrence_end_ck",
      sql`${t.endMonth} is null or (${t.endMonth} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and ${t.endMonth} >= ${t.startMonth})`
    ),
  ]
);

/**
 * Un mes ya generado de una plantilla: `(recurrence_id, period)` único = idempotencia. Si se borra el gasto
 * generado, `expense_id` queda en NULL pero la fila SE QUEDA: ese mes no se vuelve a generar.
 */
export const expenseRecurrenceRun = pgTable(
  "expense_recurrence_run",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    recurrenceId: text("recurrence_id").notNull(),
    /** El mes (`AAAA-MM`). */
    period: text("period").notNull(),
    expenseId: text("expense_id").references(() => expenseItem.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.recurrenceId, t.period] }),
    index("expense_recurrence_run_expense_idx").on(t.expenseId),
    check("expense_recurrence_run_period_ck", sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    foreignKey({
      name: "expense_recurrence_run_recurrence_fk",
      columns: [t.organizationId, t.recurrenceId],
      foreignColumns: [expenseRecurrence.organizationId, expenseRecurrence.id],
    }).onDelete("cascade"),
  ]
);


/* ============================================================
 * Módulo de Fidelización Virtual (Apple Wallet / Google Wallet)
 * ============================================================ */

/**
 * Estructura TypeScript para los hitos/premios de fidelización.
 */
export type LoyaltyMilestone = {
  stamps: number;          // Número de sello en el que se activa (ej: 4, 8)
  title: string;           // Título corto (ej: "20% Descuento", "Corte Gratis")
  rewardType: "service_free" | "percentage_discount" | "product_free";
  discountPercentage?: number; // Opcional si es porcentaje
  /** @deprecated Un solo servicio (formato anterior). Se lee como `serviceIds: [id]`. */
  serviceIdRestriction?: string;
  /** Servicios donde se puede canjear el premio (descuento o servicio gratis). Vacío/ausente = cualquiera. */
  serviceIds?: string[];
  /** Vigencia opcional del premio, en días desde que se desbloquea (ausente = no vence). Ver `lib/loyalty-expiry.ts`. */
  expiresInDays?: number;
};

/* ============================================================
 * Módulo de Cuadre de Caja y Turnos (Nuevo para control empresarial)
 * ============================================================ */

export const cashRegisterShift = pgTable(
  "cash_register_shift",
  {
    id: text("id").primaryKey(), // prefix: 'shf'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    
    openedByUserId: text("opened_by_user_id")
      .notNull()
      .references(() => user.id),
    closedByUserId: text("closed_by_user_id")
      .references(() => user.id),

    status: text("status", { enum: ["open", "closed"] })
      .notNull()
      .default("open"),

    // Dinero en centavos
    initialCashCents: integer("initial_cash_cents").notNull().default(0),
    finalCashCents: integer("final_cash_cents"), // Contado físico al cerrar
    expectedCashCents: integer("expected_cash_cents"), // Calculado por el sistema

    totalSalesCents: integer("total_sales_cents").notNull().default(0),
    totalCommissionsCents: integer("total_commissions_cents").notNull().default(0),
    totalExpensesCents: integer("total_expenses_cents").notNull().default(0),
    netProfitCents: integer("net_profit_cents").notNull().default(0),

    openedAt: timestamp("opened_at").notNull().defaultNow(),
    closedAt: timestamp("closed_at"),
    notes: text("notes"),
  },
  (t) => [
    index("cash_register_shift_org_status_idx").on(t.organizationId, t.status),
    index("cash_register_shift_org_date_idx").on(t.organizationId, t.openedAt),
    // Evita que existan dos turnos abiertos simultáneamente por organización
    uniqueIndex("cash_register_shift_org_open_uq")
      .on(t.organizationId)
      .where(sql`${t.status} = 'open'`),
    check("cash_register_shift_initial_nonneg", sql`${t.initialCashCents} >= 0`),
  ]
);

/* ============================================================
 * Preferencias de Vista y Paginación de Tablas (UI)
 * ============================================================ */

export const userUiPreferences = pgTable(
  "user_ui_preferences",
  {
    id: text("id").primaryKey(), // prefix: 'pref'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    
    // Guardar filas por página preferidas por vista (ej: {"clients": 25, "sales": 50})
    tablePageSizes: jsonb("table_page_sizes").$type<Record<string, number>>().notNull().default({}),
    
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("user_ui_preferences_org_user_uq").on(t.organizationId, t.userId),
  ]
);

/* ============================================================
 * Menú lateral personalizable (por organización)
 * ============================================================ */

/**
 * Configuración del menú lateral de una organización. Dos tipos de fila:
 *
 * - `active`: el menú que se ve hoy (a lo sumo UNA por organización). Sin fila, manda el menú estándar.
 * - `template`: una plantilla guardada por la organización (con su `name`, único sin importar mayúsculas).
 *
 * Las plantillas BASE del sistema NO viven aquí: están en código (`lib/menu-config.ts`) y son de solo lectura; editar
 * una deja la copia personalizada en la fila `active` (con `base_key` = la plantilla de la que partió).
 *
 * `config` es solo VISIBILIDAD, orden, nombres e iconos: no concede ni quita acceso (eso lo deciden los guardias de
 * cada pantalla, el rol, el plan y las banderas) y ocultar un ítem jamás borra datos. Se valida con `menuConfigSchema`
 * al escribir; al leer, una configuración que ya no cumpla el esquema se ignora (vale el menú estándar).
 */
export const menuConfig = pgTable(
  "menu_config",
  {
    id: text("id").primaryKey(), // prefix: 'mnu'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["active", "template"] }).notNull(),
    /** Nombre de la plantilla guardada; `null` en la configuración activa. */
    name: text("name"),
    /** De qué plantilla partió (llave de una base del sistema o id de una guardada); informativo. */
    baseKey: text("base_key"),
    config: jsonb("config").$type<{ v: 1; groups: unknown[] }>().notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("menu_config_org_idx").on(t.organizationId, t.kind),
    // A lo sumo una configuración activa por organización.
    uniqueIndex("menu_config_active_uq").on(t.organizationId).where(sql`${t.kind} = 'active'`),
    // Dos plantillas de una organización no se llaman igual (sin importar mayúsculas).
    uniqueIndex("menu_config_template_name_uq")
      .on(t.organizationId, sql`lower(${t.name})`)
      .where(sql`${t.kind} = 'template'`),
    check("menu_config_kind", sql`${t.kind} in ('active', 'template')`),
    check(
      "menu_config_name",
      sql`(${t.kind} = 'active' and ${t.name} is null) or (${t.kind} = 'template' and char_length(${t.name}) between 1 and 60)`
    ),
  ]
);

/* ============================================================
 * Módulo SaaS: Suscripciones, Planes y Categorías de Sector
 * ============================================================ */

/**
 * Planes de suscripción disponibles en la plataforma SaaS (ej: Básico, Pro, Enterprise).
 * Define los límites y los módulos habilitados por defecto para cada nivel.
 */
export const plan = pgTable(
  "plan",
  {
    id: text("id").primaryKey(), // prefix: 'plan'
    name: text("name").notNull(), // Ej: "Pro", "Enterprise"
    slug: text("slug").notNull().unique(), // Ej: "pro", "enterprise"
    description: text("description"),
    priceMonthlyCents: integer("price_monthly_cents").notNull().default(0),
    
    /** Límites y capacidades del plan en formato JSON */
    features: jsonb("features").$type<{
      maxStaff?: number; // Límite de personal (-1 = ilimitado)
      maxMonthlyAiTurns?: number; // Límite de turnos de IA al mes
      /** Automatizaciones ENCENDIDAS a la vez. Ausente o -1 = ilimitadas (los planes de hoy no la fijan). */
      maxActiveFlows?: number;
      /** Monedas: cuota mensual en UNIDADES (1 moneda = 100 unidades). -1 = ilimitada; ausente = el plan no mide. */
      monthlyCoins?: number;
      channels: ("whatsapp" | "instagram" | "messenger" | "tiktok")[];
      modules: ("agenda" | "salon" | "atribucion" | "loyalty" | "finances")[];
    }>().notNull(),

    active: boolean("active").notNull().default(true),
    /** 045 — Días de prueba gratis. Un plan con `trialDays` es un plan de PRUEBA (Demo); null = plan de pago. */
    trialDays: integer("trial_days"),
    /** 045 — Moneda del precio. El MRR solo suma los planes de una misma moneda. */
    currency: text("currency").notNull().default("PEN"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("plan_price_nonneg", sql`${t.priceMonthlyCents} >= 0`),
    check("plan_trial_days_nonneg", sql`${t.trialDays} is null or ${t.trialDays} >= 0`),
  ]
);

/**
 * Suscripción activa de una organización en la plataforma SaaS.
 */
export const subscription = pgTable(
  "subscription",
  {
    id: text("id").primaryKey(), // prefix: 'sub'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    planId: text("plan_id")
      .notNull()
      .references(() => plan.id),
    
    status: text("status", { enum: ["trialing", "active", "past_due", "canceled", "paused"] })
      .notNull()
      .default("trialing"),
    
    currentPeriodStart: timestamp("current_period_start").notNull().defaultNow(),
    currentPeriodEnd: timestamp("current_period_end").notNull(),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),

    /** 045 — Cuándo empezó la prueba y cuándo se convirtió a pago (null mientras no). */
    trialStartedAt: timestamp("trial_started_at"),
    convertedAt: timestamp("converted_at"),
    /** 045 — Por qué está en este estado: `trial_ended` (la prueba venció), `payment_failed`, `manual`… */
    statusReason: text("status_reason"),
    statusChangedAt: timestamp("status_changed_at"),

    /** 046 — Cobro automático. null = cobro manual (como en 045). Solo la puerta de `saas/subscription.ts` lo escribe. */
    billingProvider: text("billing_provider", { enum: ["mercadopago"] }),
    mpPreapprovalId: text("mp_preapproval_id"),
    mpPayerId: text("mp_payer_id"),
    mpStatus: text("mp_status"),
    /** Monto mensual realmente acordado con la pasarela (precio pactado: no cambia si cambia el del plan). */
    billedAmountCents: integer("billed_amount_cents"),
    billedCurrency: text("billed_currency"),
    /** Cambio a un plan más barato programado para el próximo corte. */
    pendingPlanId: text("pending_plan_id").references(() => plan.id),
    lastPaymentAt: timestamp("last_payment_at"),
    nextPaymentAt: timestamp("next_payment_at"),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("subscription_org_uq").on(t.organizationId),
    index("subscription_status_idx").on(t.status),
    uniqueIndex("subscription_mp_preapproval_uq").on(t.mpPreapprovalId).where(sql`${t.mpPreapprovalId} is not null`),
  ]
);

/**
 * 045 — Historia de las suscripciones: append-only. Sin ella el CRM solo sabe en qué estado está cada
 * organización HOY, y «cuántas pruebas convirtieron» no tiene respuesta (un `canceled` de hoy no recuerda que
 * fue `active`). Mismo principio que `lead_stage_event`: la ÚNICA puerta que escribe `subscription.status`,
 * `plan_id` y los periodos (y por tanto esta tabla) es `src/server/saas/subscription.ts`; una prueba de
 * vigilancia lo comprueba.
 */
export const subscriptionEvent = pgTable(
  "subscription_event",
  {
    id: text("id").primaryKey(), // prefix: 'sev'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    type: text("type", {
      enum: [
        "trial_started",
        "converted",
        "reactivated",
        "plan_changed",
        "status_changed",
        "trial_extended",
        "period_changed",
        "expired",
        "assigned",
        "renewed",
        "payment_failed",
        "refunded",
      ],
    }).notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    /** Snapshots del plan (id y nombre): sobreviven a que un plan se retire o se renombre. */
    fromPlanId: text("from_plan_id"),
    fromPlanName: text("from_plan_name"),
    toPlanId: text("to_plan_id"),
    toPlanName: text("to_plan_name"),
    periodEndBefore: timestamp("period_end_before"),
    periodEndAfter: timestamp("period_end_after"),
    /** `signup` (el alta) · `admin` (el panel) · `system` (el temporizador) · `payment` (el cobro, paso 2). */
    source: text("source", { enum: ["signup", "admin", "system", "payment"] }).notNull(),
    actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    reason: text("reason"),
    /** true = fila SEMBRADA en la migración, no observada: cuenta en los totales pero no en la conversión. */
    approximate: boolean("approximate").notNull().default(false),
    /** 046 — El id del cobro de la pasarela que originó el evento (cruza historia y cobros). */
    providerRef: text("provider_ref"),
    occurredAt: timestamp("occurred_at").notNull().defaultNow(),
  },
  (t) => [
    index("sev_org_occurred_idx").on(t.organizationId, t.occurredAt),
    index("sev_type_occurred_idx").on(t.type, t.occurredAt),
  ]
);

/**
 * 045 — Rastro de todo lo que hace un Super Admin sobre otras organizaciones (y de quién recibe o pierde la
 * bandera). Append-only. `target_organization_id` NO cascadea: la auditoría sobrevive a que se elimine el
 * negocio (por eso guarda también su nombre).
 */
export const superAdminAudit = pgTable(
  "super_admin_audit",
  {
    id: text("id").primaryKey(), // prefix: 'saa'
    /** null = lo hizo el operador del servidor por línea de comandos (grant/revoke). */
    actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    actorEmail: text("actor_email"),
    action: text("action").notNull(),
    targetOrganizationId: text("target_organization_id"),
    targetOrganizationName: text("target_organization_name"),
    targetUserId: text("target_user_id"),
    before: jsonb("before").$type<Record<string, unknown> | null>(),
    after: jsonb("after").$type<Record<string, unknown> | null>(),
    reason: text("reason"),
    ip: text("ip"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("saa_created_idx").on(t.createdAt),
    index("saa_target_org_idx").on(t.targetOrganizationId, t.createdAt),
  ]
);

/**
 * Categorías de sector preconfiguradas (Templates base).
 * Ejemplo: Barbería/Salón, Clínica/Salud, Consultoría/Servicios, Inmobiliaria.
 */
export const businessCategory = pgTable(
  "business_category",
  {
    id: text("id").primaryKey(), // prefix: 'bcat'
    key: text("key").notNull().unique(), // ej: 'salon', 'health', 'services'
    name: text("name").notNull(), // ej: 'Salón de Belleza / Barbería'
    description: text("description"),
    
    /** Vocabulario / Etiquetas adaptadas al sector para la interfaz (UI) */
    labels: jsonb("labels").$type<{
      staffName: string; // ej: "Barbero", "Doctor", "Especialista"
      serviceName: string; // ej: "Corte", "Consulta", "Servicio"
      resourceName: string; // ej: "Silla", "Consultorio", "Cabina"
      clientName: string; // ej: "Cliente", "Paciente"
    }>().notNull(),

    /** Módulos y banderas encendidas por defecto para este sector */
    defaultModules: jsonb("default_modules").$type<string[]>().notNull().default([]),
    
    createdAt: timestamp("created_at").notNull().defaultNow(),
  }
);

/**
 * Perfil de negocio y personalizaciones libres (Overrides) por organización.
 * Permite adaptar la categoría base a los requerimientos específicos del cliente.
 */
export const businessProfile = pgTable(
  "business_profile",
  {
    id: text("id").primaryKey(), // prefix: 'bpro'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    categoryId: text("category_id")
      .notNull()
      .references(() => businessCategory.id),
    
    /** Personalizaciones o cambios específicos (Overrides) sobre los labels de la categoría */
    customLabels: jsonb("custom_labels").$type<Record<string, string>>().notNull().default({}),
    
    /** Reglas o instrucciones especiales inyectadas directamente al prompt de la IA */
    customAiPromptRules: text("custom_ai_prompt_rules"),

    /**
     * Si el propietario ya eligió su sector. `pending`: el negocio nació con el sector por defecto y
     * el panel le ofrece elegir (un modal que se puede omitir); `skipped`: lo dejó para después;
     * `chosen`: lo eligió. El valor por defecto es `chosen` a propósito: una fila que no pasó por
     * el alta (creada a mano o anterior a esto) nunca debe mostrar el asistente.
     */
    sectorStatus: text("sector_status", { enum: ["pending", "skipped", "chosen"] })
      .notNull()
      .default("chosen"),
    
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("business_profile_org_uq").on(t.organizationId),
  ]
);


/**
 * Configuración de la tarjeta de fidelidad de la organización.
 * Permite al negocio personalizar su programa a su total libertad.
 */
export const loyaltySettings = pgTable(
  "loyalty_settings",
  {
    id: text("id").primaryKey(), // prefix: 'lgs'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    
    // Nombre y diseño visual de los pases (Apple / Google Wallet)
    cardTitle: text("card_title").notNull().default("Tarjeta VIP"),
    brandColor: text("brand_color").notNull().default("#111827"), // Color HEX para el pase
    logoMediaId: text("logo_media_id").references(() => mediaLibraryItem.id, { onDelete: "set null" }),
    
    /** Imagen o icono personalizado para los sellos (ej: tijera, navaja) */
    stampIconMediaId: text("stamp_icon_media_id").references(() => mediaLibraryItem.id, { onDelete: "set null" }),

    /** 
     * Hitos o premios configurados por el negocio (Multi-recompensas).
     * Ejemplo: [{ stamps: 4, title: "20% Descuento", rewardType: "percentage_discount", discountPercentage: 20 }, 
     *           { stamps: 8, title: "Corte Gratis", rewardType: "service_free" }]
     */
    milestones: jsonb("milestones").$type<LoyaltyMilestone[]>().notNull().default([
      { stamps: 10, title: "Corte de cabello gratis", rewardType: "service_free" }
    ]),

    /** Interruptor del programa de sellos: apagado, ninguna venta suma sello. */
    enabled: boolean("enabled").notNull().default(true),
    /** Servicios que dan sello al venderse. Vacío = todos. */
    eligibleServiceIds: jsonb("eligible_service_ids").$type<string[]>().notNull().default([]),
    /** Monto mínimo de la venta (centavos) para ganar 1 sello. 0 = cualquier venta suma. */
    minStampAmountCents: integer("min_stamp_amount_cents").notNull().default(0),

    /* Campaña de cumpleaños (Ajustes → Marketing): vive aquí porque comparte el sello «sin sello». */
    /** Interruptor de la campaña: apagada, Caja no ofrece el descuento de cumpleaños. */
    birthdayEnabled: boolean("birthday_enabled").notNull().default(true),
    /** Porcentaje de la rebaja de cumpleaños. */
    birthdayPercentage: integer("birthday_percentage").notNull().default(20),
    /** Servicios sobre los que aplica el descuento de cumpleaños. Vacío = todos. */
    birthdayServiceIds: jsonb("birthday_service_ids").$type<string[]>().notNull().default([]),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("loyalty_settings_org_uq").on(t.organizationId),
  ]
);

/**
 * Tarjeta de fidelización digital activa de un contacto/cliente.
 */
export const customerLoyaltyCard = pgTable(
  "customer_loyalty_card",
  {
    id: text("id").primaryKey(), // prefix: 'clc'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    
    currentStamps: integer("current_stamps").notNull().default(0),
    totalStampsEarned: integer("total_stamps_earned").notNull().default(0),
    totalRewardsRedeemed: integer("total_rewards_redeemed").notNull().default(0),
    
    // Identificadores únicos para sincronización con Apple Wallet / Google Wallet pases
    walletPassIdentifier: text("wallet_pass_identifier").unique(),
    
    lastStampedAt: timestamp("last_stamped_at"),
    /**
     * Cuándo se desbloqueó cada premio y hasta qué día vale, por sellos del hito (`{"4": {unlockedAt, expiresOn}}`).
     * Se escribe al cruzar el hito y se quita al canjearlo. Forma y reglas: `lib/loyalty-expiry.ts`.
     */
    rewardUnlocks: jsonb("reward_unlocks").$type<Record<string, { unlockedAt: string; expiresOn: string | null }>>().notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("customer_loyalty_card_org_contact_uq").on(t.organizationId, t.contactId),
    index("customer_loyalty_card_org_idx").on(t.organizationId),
    check("clc_current_stamps_nonneg", sql`${t.currentStamps} >= 0`),
  ]
);

/**
 * Historial de transacciones de sellos (ganados, canjeados, bloqueados por cumpleaños o ajustados).
 */
export const loyaltyTransaction = pgTable(
  "loyalty_transaction",
  {
    id: text("id").primaryKey(), // prefix: 'ltr'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    cardId: text("card_id")
      .notNull()
      .references(() => customerLoyaltyCard.id, { onDelete: "cascade" }),
    saleId: text("sale_id").references(() => serviceSale.id, { onDelete: "set null" }), // Relacionado opcionalmente a una venta de caja
    
    type: text("type", { enum: ["earned", "redeemed", "birthday_excluded", "adjusted"] }).notNull(),
    stampsChange: integer("stamps_change").notNull(), // +1 para ganado, -10 para canjeado, 0 para cumpleaños
    notes: text("notes"), // Ej: "Sello por corte clásico", "Bloqueado por descuento de cumpleaños 20%"
    
    staffId: text("staff_id").references(() => staff.id, { onDelete: "set null" }), // Quién aplicó el sello en caja
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("loyalty_transaction_org_card_idx").on(t.organizationId, t.cardId),
    index("loyalty_transaction_org_created_idx").on(t.organizationId, t.createdAt),
    // Una venta da A LO SUMO un sello vigente: la base lo garantiza aunque dos procesos (edición, regularización) coincidan.
    // Al retirar un sello se separa de la venta (`sale_id` = null), así que una venta puede volver a ganarlo.
    uniqueIndex("loyalty_transaction_sale_earned_uq").on(t.saleId).where(sql`${t.type} = 'earned' and ${t.saleId} is not null`),
  ]
);

/**
 * Cumpleaños — saludo MANUAL registrado desde el Panel («Saludar» abre WhatsApp con el texto listo). Cuenta como
 * «contactado» en las métricas de cumpleaños aunque el CRM no pueda confirmar la entrega (el mensaje sale desde el
 * teléfono de quien saluda, no por la API). Uno por cliente y AÑO del cumpleaños: saludar dos veces no duplica.
 */
export const birthdayGreeting = pgTable(
  "birthday_greeting",
  {
    id: text("id").primaryKey(), // prefix: 'bgr'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    /** Año del cumpleaños saludado (el del mes que muestra el Panel, en la zona del negocio). */
    year: integer("year").notNull(),
    /** Quién saludó (puede borrarse la cuenta: el registro se conserva). */
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("birthday_greeting_org_contact_year_uq").on(t.organizationId, t.contactId, t.year)]
);

/**
 * Cumpleaños — rescate de fin de mes («Última oportunidad»): el CONTROL de a quién ya se le lanzó el rescate del
 * mes. Se reclama la fila ANTES de encolar la ejecución (índice único org + cliente + periodo) y se suelta si el
 * encolado falla: dos lanzamientos simultáneos, o con flujos distintos, nunca le mandan dos rescates al mismo
 * cliente en el mes. La ejecución vive en el motor de automatizaciones con la llave `birthday_rescue:AAAA-MM`.
 */
export const birthdayRescue = pgTable(
  "birthday_rescue",
  {
    id: text("id").primaryKey(), // prefix: 'brs'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    /** Mes del rescate: `AAAA-MM` (el mes del cumpleaños, en la zona del negocio). */
    period: text("period").notNull(),
    /** El flujo MANUAL con que se envió (si se borra el flujo, el control se conserva). */
    flowId: text("flow_id").references(() => automationFlow.id, { onDelete: "set null" }),
    /** Quién lo lanzó. */
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("birthday_rescue_org_contact_period_uq").on(t.organizationId, t.contactId, t.period)]
);

/**
 * Cumpleaños — ajustes del rescate de fin de mes (uno por organización). Sin fila valen los de fábrica
 * (`RESCUE_SETTINGS_DEFAULTS` en `lib/salon/birthday-rescue.ts`): rescate solo a mano, ventana de cierre de 7 días y
 * margen de 7 días sin atención reciente.
 */
export const birthdayRescueSettings = pgTable(
  "birthday_rescue_settings",
  {
    id: text("id").primaryKey(), // prefix: 'brt'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** El barrido lanza el rescate solo, una vez al día dentro de la ventana de cierre. */
    autoEnabled: boolean("auto_enabled").notNull().default(false),
    /** El flujo MANUAL con que sale el rescate automático (si se borra, el automático avisa que no pudo salir). */
    flowId: text("flow_id").references(() => automationFlow.id, { onDelete: "set null" }),
    /** Ventana de cierre: el rescate sale cuando quedan estos días del mes o menos. */
    windowDays: integer("window_days").notNull().default(7),
    /** Margen: no se rescata a quien se atendió hace menos de estos días. */
    minGapDays: integer("min_gap_days").notNull().default(7),
    /** Hora local del negocio desde la que sale el rescate automático. */
    sendHour: integer("send_hour").notNull().default(10),
    /** Beneficio en palabras del negocio («20% de descuento», «un postre de cortesía»); vacío = el de Caja. */
    benefitText: text("benefit_text"),
    /** Último día (del negocio, AAAA-MM-DD) en que corrió el rescate automático: una pasada por día. */
    lastAutoRunOn: text("last_auto_run_on"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("birthday_rescue_settings_org_uq").on(t.organizationId)]
);

/**
 * Ciclo de recompra — registro de recordatorios (trazabilidad y freno anti-repetición). Una fila por cliente y por
 * AUSENCIA: `last_visit` (su última visita cuando se le recordó) identifica el episodio y el índice único impide un
 * segundo recordatorio por la misma ausencia aunque se pulse dos veces o coincidan el automático y el botón. Se
 * RECLAMA antes de encolar y se suelta si el encolado falla. El envío real y su resultado final viven en el historial del
 * motor (`automation_run` con la llave `repurchase:AAAA-MM-DD`); aquí solo se guarda qué se pidió y por qué canal.
 */
export const repurchaseReminder = pgTable(
  "repurchase_reminder",
  {
    id: text("id").primaryKey(), // prefix: 'rpr'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    /** Su última visita (AAAA-MM-DD, día del negocio) cuando se le recordó: la «ausencia» a la que corresponde. */
    lastVisit: text("last_visit").notNull(),
    /** Cómo estaba frente a su ciclo: por vencer o ya le toca. */
    status: text("status", { enum: ["soon", "due"] }).notNull(),
    cycleDays: real("cycle_days").notNull(),
    cycleSource: text("cycle_source", { enum: ["own", "group", "global"] }).notNull(),
    daysSince: integer("days_since").notNull(),
    /** `engine` = por un flujo del motor (respeta baja, tope y ventana de 24 h) · `wa_link` = respaldo: se abrió WhatsApp con el mensaje. */
    channel: text("channel", { enum: ["engine", "wa_link"] }).notNull(),
    origin: text("origin", { enum: ["manual", "auto"] }).notNull(),
    outcome: text("outcome", { enum: ["queued", "sent", "failed", "opened"] }).notNull(),
    flowId: text("flow_id").references(() => automationFlow.id, { onDelete: "set null" }),
    /** Quién lo pidió (`null` = el automático). */
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("repurchase_reminder_org_contact_visit_uq").on(t.organizationId, t.contactId, t.lastVisit),
    index("repurchase_reminder_org_contact_idx").on(t.organizationId, t.contactId, t.createdAt),
  ]
);

/**
 * Ciclo de recompra — ajustes de los recordatorios (uno por organización). Sin fila valen los de fábrica
 * (`REPURCHASE_SETTINGS_DEFAULTS` en `lib/salon/repurchase-reminder.ts`): solo a mano, 14 días de enfriamiento.
 */
export const repurchaseSettings = pgTable(
  "repurchase_settings",
  {
    id: text("id").primaryKey(), // prefix: 'rps'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    autoEnabled: boolean("auto_enabled").notNull().default(false),
    /** El flujo MANUAL con que salen los recordatorios (si se borra, el automático no sale y «Recordar» vuelve al respaldo con enlace). */
    flowId: text("flow_id").references(() => automationFlow.id, { onDelete: "set null" }),
    cooldownDays: integer("cooldown_days").notNull().default(14),
    includeSoon: boolean("include_soon").notNull().default(false),
    sendHour: integer("send_hour").notNull().default(10),
    /** Último día (del negocio, AAAA-MM-DD) en que corrió el automático: una pasada por día. */
    lastAutoRunOn: text("last_auto_run_on"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("repurchase_settings_org_uq").on(t.organizationId)]
);

/**
 * Cumpleaños — control de los avisos de la campanita por envíos que fallaron o no salieron. Una fila por
 * organización + llave (`tipo:flujo:periodo`); `count` es a cuántos clientes cubrió el último aviso: solo se vuelve
 * a avisar si el número CRECE (nuevos afectados), nunca en cada pasada del barrido.
 */
export const birthdayAlert = pgTable(
  "birthday_alert",
  {
    id: text("id").primaryKey(), // prefix: 'bra'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    count: integer("count").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("birthday_alert_org_key_uq").on(t.organizationId, t.key)]
);



/* ============================================================
 * Dominio (toda tabla lleva organization_id NOT NULL + índice org-first)
 * ============================================================ */

export const contact = pgTable(
  "contact",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /**
     * Llave de resolución WhatsApp (003): teléfono normalizado (521→52) o
     * `bsuid:<id>` cuando Meta no manda wa_id. Estable de por vida.
     */
    /**
     * 014: canal por el que vive este contacto. Aditivo y con default: toda
     * fila existente sigue significando exactamente lo mismo.
     */
    channel: text("channel", { enum: ["whatsapp", "instagram", "messenger", "tiktok"] })
      .notNull()
      .default("whatsapp"),
    /**
     * Llave de resolucion. WhatsApp: telefono normalizado (521 a 52) o
     * `bsuid:<id>`. Instagram (014): `ig:<IGSID>`. Estable de por vida.
     * El nombre `wa_identity` se conserva porque es contrato publicado:
     * `/api/bot/context?waIdentity=...` lo recibe y lo devuelve, y hay
     * cerebros externos que dependen de el.
     */
    waIdentity: text("wa_identity").notNull(),
    /** Teléfono como ATRIBUTO opcional (003): falta en contactos BSUID. */
    phone: text("phone"),
    /** Business-Scoped User ID si se conoce (003). */
    waUserId: text("wa_user_id"),
    name: text("name").notNull(),
    /**
     * Quién puso este nombre.
     *
     * `perfil` = lo trajo WhatsApp y puede seguir actualizandose solo;
     * `manual` = lo escribio una persona en el CRM y NADIE lo pisa.
     *
     * Existe porque las dos cosas se necesitan a la vez: un contacto que
     * cambia su nombre de WhatsApp tiene que reflejarse (#51), y el operador
     * que renombro a alguien como "Juan - obra Polanco" no puede perder ese
     * trabajo con el siguiente mensaje.
     */
    nameSource: text("name_source", { enum: ["perfil", "manual"] })
      .notNull()
      .default("perfil"),
    notes: text("notes"),
    /**
     * Ficha de calificación que levanta un cerebro externo por
     * `PUT /api/bot/ficha`. Es un objeto libre a propósito: los datos que
     * importan de un lead los define cada negocio (una clínica querrá
     * "tratamiento", una constructora "metros"), y cablearlos como columnas
     * obligaría a migrar el CRM cada vez que alguien cambia su cuestionario.
     * Merge campo a campo; `null` explícito borra la clave.
     */
    ficha: jsonb("ficha").$type<Record<string, unknown>>(),
    /**
     * De dónde salió el prospecto. NULL = nadie la capturó, y entonces la API
     * la deduce. Así no hace falta backfill ni marcar en falso los contactos
     * que ya existían.
     */
    source: text("source", {
      enum: ["anuncio", "organico", "referido", "conocido", "otro"],
    }),
    /**
     * 027 — El agente no le responde a esta persona: clientes, miembros,
     * proveedores — gente a la que el dueño quiere atender él mismo.
     *
     * Vive en el CONTACTO y no solo en la conversación porque un contacto
     * importado todavía no tiene conversación (no se crean hilos vacíos), y
     * porque al eliminar una conversación (026) la siguiente nacería con el
     * agente encendido. La conversación lo hereda al crearse
     * (`getOrCreateConversation`); después manda el interruptor de la Bandeja.
     */
    aiPaused: boolean("ai_paused").notNull().default(false),
    /** Cumpleaños (solo día y mes; el año no se pide). Ambos o ninguno. */
    birthdayDay: smallint("birthday_day"),
    birthdayMonth: smallint("birthday_month"),
    /**
     * Módulo SALON: es cliente del salón. Se enciende con la primera venta en
     * Caja o al darlo de alta en Clientes; «eliminar cliente» solo lo apaga (el
     * contacto y sus ventas quedan).
     */
    salonClient: boolean("salon_client").notNull().default(false),
    /**
     * 037 — Baja de mensajes automáticos: desde cuándo el contacto pidió no recibirlos (NULL = los recibe). El
     * motor de automatizaciones no envía a quien la tiene; no afecta lo que escribe una persona del CRM.
     */
    optedOutAt: timestamp("opted_out_at"),
    /** Cómo se dio de baja: la palabra clave de su mensaje o la marca manual del operador. */
    optOutSource: text("opt_out_source", { enum: ["keyword", "manual"] }),
    /**
     * Permiso para PROMOCIONES (Segmentos, Paso 3): desde cuándo aceptó recibir mensajes de WhatsApp y cómo se supo. NO lo
     * pide el saludo de cumpleaños ni los recordatorios (registrar al cliente ya cuenta como aceptar esos): solo una
     * campaña de tipo «Promoción» (o un seguimiento que el negocio decida exigir) deja fuera a quien no lo tiene.
     */
    whatsappConsentAt: timestamp("whatsapp_consent_at"),
    whatsappConsentSource: text("whatsapp_consent_source", { enum: ["presencial", "formulario", "mensaje", "otro"] }),
    whatsappConsentBy: text("whatsapp_consent_by").references(() => user.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    // 014: el canal entra en la llave. Sin el, un IGSID que coincidiera con
    // un telefono normalizado mezclaria dos personas en silencio.
    uniqueIndex("contact_org_channel_identity_uq").on(
      t.organizationId,
      t.channel,
      t.waIdentity
    ),
    index("contact_org_wa_user_id_idx").on(t.organizationId, t.waUserId),
    index("contact_org_name_idx").on(t.organizationId, t.name),
  ]
);

export const pipelineStage = pgTable(
  "pipeline_stage",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    /** open = etapa normal · won / lost = anclas no borrables */
    kind: text("kind", { enum: ["open", "won", "lost"] })
      .notNull()
      .default("open"),
    /**
     * 044 — Qué papel juega esta etapa en el avance AUTOMÁTICO del lead (primer mensaje → conversación,
     * cita → interesado, venta → cliente). NULL = el dueño la puso a propósito y ninguna regla la toca.
     * Única por organización: las reglas necesitan UNA etapa de destino, y el nombre no sirve (es del negocio).
     */
    autoRole: text("auto_role", { enum: ["new", "conversation", "interested", "client"] }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("stage_org_pos_idx").on(t.organizationId, t.position),
    uniqueIndex("stage_org_auto_role_uq")
      .on(t.organizationId, t.autoRole)
      .where(sql`${t.autoRole} is not null`),
  ]
);

/**
 * Etiquetas de contacto: palabras propias del negocio («VIP», «Cita pendiente»). Las asigna una persona
 * desde la ficha o un flujo de automatización (`add_tag`). Únicas por organización y nombre.
 */
export const tag = pgTable(
  "tag",
  {
    id: text("id").primaryKey(), // prefix: 'tag'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Clave de la paleta (`src/lib/tags.ts`), no un color libre: se ve bien en claro y oscuro. */
    color: text("color").notNull().default("slate"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("tag_org_name_uq").on(t.organizationId, t.name)]
);

/** Qué etiquetas tiene cada contacto. `organization_id` va aquí también para que toda consulta pase por `scoped()`. */
export const contactTag = pgTable(
  "contact_tag",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tag.id, { onDelete: "cascade" }),
    assignedAt: timestamp("assigned_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.tagId] }), index("contact_tag_tag_idx").on(t.tagId)]
);

export const lead = pgTable(
  "lead",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    stageId: text("stage_id")
      .notNull()
      .references(() => pipelineStage.id),
    position: integer("position").notNull().default(0),
    /**
     * Monto de la negociación en CENTAVOS ENTEROS. NULL = nadie lo capturó, que
     * no es lo mismo que cero: un trato sin monto no vale $0, simplemente no se
     * sabe, y el tablero lo dice con palabras en vez de sumar un cero.
     */
    amountCents: integer("amount_cents"),
    /** Moneda del monto; la del negocio al capturarlo (Ajustes → Marca). */
    currency: text("currency"),
    /**
     * Prioridad de cierre. NULL = nadie la ha decidido, que NO es lo mismo que
     * "media": nada la escribe automáticamente, así que el dueño puede confiar
     * en que lo que ve es lo que él puso.
     */
    priority: text("priority", { enum: ["alta", "media", "baja"] }),
    priorityUpdatedAt: timestamp("priority_updated_at"),
    lastActivityAt: timestamp("last_activity_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("lead_contact_uq").on(t.contactId),
    // 044: la página de una columna (orden estable por posición y id) y los deltas del tablero.
    index("lead_board_idx").on(t.organizationId, t.stageId, t.position, t.id),
    index("lead_org_updated_idx").on(t.organizationId, t.updatedAt),
  ]
);

/**
 * Bitácora de movimientos de etapa: append-only. Nada se actualiza ni se borra;
 * corregir un dato es agregar un movimiento nuevo.
 *
 * Es el cimiento de todo lo histórico: sin ella el CRM solo sabe dónde está
 * cada lead HOY, y "¿cuánto cerré en julio?" no tiene respuesta.
 *
 * Regla dura: la ÚNICA puerta que escribe aquí —y que escribe `lead.stage_id`—
 * es `src/server/leads/stage-history.ts`. Un unit test de vigilancia falla si
 * aparece otra escritura, porque un camino que mueva el lead sin registrar el
 * evento no truena: solo hace que las gráficas mientan meses después.
 */
export const leadStageEvent = pgTable(
  "lead_stage_event",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    leadId: text("lead_id")
      .notNull()
      .references(() => lead.id, { onDelete: "cascade" }),
    /** Denormalizado a propósito: casi toda agregación cruza con el contacto,
     *  y el join extra se pagaría en cada consulta. */
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    /** NULL = el lead nació en `toStage` (evento de creación). */
    fromStageId: text("from_stage_id").references(() => pipelineStage.id, {
      onDelete: "set null",
    }),
    fromStageName: text("from_stage_name"),
    toStageId: text("to_stage_id").references(() => pipelineStage.id, {
      onDelete: "set null",
    }),
    /** Snapshots: sobreviven al renombre y al borrado de la etapa, para que
     *  reorganizar el tablero de hoy no reescriba el embudo del pasado. */
    toStageName: text("to_stage_name").notNull(),
    toStageKind: text("to_stage_kind", { enum: ["open", "won", "lost"] })
      .notNull()
      .default("open"),
    /** Cuándo PASÓ (no cuándo se registró). */
    occurredAt: timestamp("occurred_at").notNull().defaultNow(),
    /** NULL = no lo movió una persona (bot, sistema, migración). */
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    source: text("source", {
      enum: ["dueno", "bot", "sistema", "migracion"],
    })
      .notNull()
      .default("dueno"),
    /** true = fecha SEMBRADA en la migración, no observada. Cuenta para los
     *  totales pero jamás para promedios de tiempo. */
    approximate: boolean("approximate").notNull().default(false),
    lossReason: text("loss_reason", {
      enum: [
        "precio",
        "no_es_perfil",
        "sin_presupuesto",
        "eligio_otro",
        "nunca_contesto",
        "otro",
      ],
    }),
    lossNote: text("loss_note"),
    /** 044 — Si lo movió una regla automática: cuál (`first_reply` | `booking` | `sale`). NULL = lo movió alguien. */
    autoRule: text("auto_rule", { enum: ["first_reply", "booking", "sale"] }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("lse_org_occurred_idx").on(t.organizationId, t.occurredAt),
    index("lse_lead_occurred_idx").on(t.leadId, t.occurredAt),
    index("lse_org_kind_occurred_idx").on(
      t.organizationId,
      t.toStageKind,
      t.occurredAt
    ),
    // Perder un trato sin motivo es imposible a nivel de BASE, no por
    // disciplina de cada ruta. La excepción es la siembra de la migración: no
    // puede inventar un motivo que nadie capturó.
    check(
      "lse_loss_reason_ck",
      sql`${t.toStageKind} <> 'lost' OR ${t.approximate} = true OR ${t.lossReason} IS NOT NULL`
    ),
  ]
);

export const conversation = pgTable(
  "conversation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    /** Conversación del Laboratorio: jamás toca la API de WhatsApp. */
    isTest: boolean("is_test").notNull().default(false),
    /**
     * 014: canal de la conversacion. Denormalizado del contacto a proposito:
     * el ruteo de salida y el filtro de la bandeja lo leen en cada mensaje.
     */
    channel: text("channel", { enum: ["whatsapp", "instagram", "messenger", "tiktok"] })
      .notNull()
      .default("whatsapp"),
    /**
     * 014: identificador del hilo en la plataforma de origen. Zernio entrega
     * un conversationId opaco ("no asumas su formato") que hace falta para
     * responder; WhatsApp no lo necesita y queda null.
     */
    channelThreadRef: text("channel_thread_ref"),
    aiEnabled: boolean("ai_enabled").notNull().default(true),
    handoffAt: timestamp("handoff_at"),
    handoffReason: text("handoff_reason", {
      // 008: manual_reply = el dueño respondió desde la app del teléfono.
      // hostilidad = el lead se puso agresivo y el agente se retiró.
      enum: [
        "cliente",
        "modelo",
        "error",
        "ventana",
        "hostilidad",
        "manual_reply",
        // Un flujo de automatización (`human_handoff`) pidió que una persona atienda la conversación.
        "automatizacion",
      ],
    }),
    lastInboundAt: timestamp("last_inbound_at"),
    lastMessageAt: timestamp("last_message_at"),
    /**
     * A5 — El último entrante que el agente dio por ATENDIDO (contestó, o decidió callar). Lo escribe el turno al
     * cerrar; el barrido durable (`tickAgent`) no vuelve a tocar un entrante marcado, así un turno que legítimamente no
     * contesta no se repite en cada pasada. Sin FK a propósito: es una marca, no una relación.
     */
    aiAttendedInboundId: text("ai_attended_inbound_id"),
    unreadCount: integer("unread_count").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    // Una conversación real por contacto; las de prueba no compiten.
    uniqueIndex("conversation_org_contact_real_uq")
      .on(t.organizationId, t.contactId)
      .where(sql`${t.isTest} = false`),
    index("conversation_org_last_idx").on(t.organizationId, t.lastMessageAt),
    // 042 — La lista de la bandeja y su cursor: la expresión EXACTA por la que se ordena.
    index("conversation_list_idx")
      .on(
        t.organizationId,
        sql`(coalesce(${t.lastMessageAt}, ${t.createdAt})) desc`,
        sql`${t.id} desc`
      )
      .where(sql`${t.isTest} = false`),
  ]
);

export const message = pgTable(
  "message",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    /** ID de WhatsApp — UNIQUE (idempotencia). Nullable en salientes de prueba. */
    waMessageId: text("wa_message_id").unique(),
    direction: text("direction", { enum: ["in", "out"] }).notNull(),
    type: text("type").notNull().default("text"),
    text: text("text"),
    status: text("status", {
      enum: ["pending", "sent", "delivered", "read", "failed"],
    })
      .notNull()
      .default("pending"),
    error: text("error"),
    aiGenerated: boolean("ai_generated").notNull().default(false),
    /**
     * 008 — Origen del saliente: IA (bot), operador del CRM, manual desde la
     * app de WhatsApp Business del teléfono (echo), o plantilla. En entrantes
     * queda el default y la UI lo ignora.
     */
    origin: text("origin", {
      enum: ["ai", "operator", "manual", "template", "automation"],
    })
      .notNull()
      .default("operator"),
    /** 008 — Adjunto del mensaje (imagen, doc, ubicación…), si lo hay. */
    mediaAssetId: text("media_asset_id").references(() => mediaAsset.id, {
      onDelete: "set null",
    }),
    waTimestamp: timestamp("wa_timestamp"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("message_org_conv_idx").on(
      t.organizationId,
      t.conversationId,
      t.createdAt
    ),
    // 042 — El hilo, el preview y la paginación hacia arriba: UNA llave de orden, la hora del evento.
    index("message_event_idx").on(
      t.organizationId,
      t.conversationId,
      sql`(coalesce(${t.waTimestamp}, ${t.createdAt})) desc`,
      sql`${t.createdAt} desc`,
      sql`${t.id} desc`
    ),
    // 041 — La barredera de envíos sin confirmar: casi siempre vacío.
    index("message_unconfirmed_idx")
      .on(t.createdAt)
      .where(
        sql`${t.direction} = 'out' and ${t.status} = 'pending' and ${t.waMessageId} is null`
      ),
  ]
);

/**
 * 041 — Un estado de entrega que llegó ANTES que su mensaje.
 *
 * Meta puede mandar `sent`/`delivered` antes de que el CRM haya guardado el
 * `wa_message_id` del mensaje que acaba de enviar. En vez de descartarlo, se
 * estaciona aquí (uno por mensaje, el de mayor rango) y se aplica en cuanto
 * el mensaje existe. Se poda a las 24 h.
 */
export const messageStatusOrphan = pgTable(
  "message_status_orphan",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    waMessageId: text("wa_message_id").notNull(),
    status: text("status", {
      enum: ["sent", "delivered", "read", "failed"],
    }).notNull(),
    /** Ya traducido a algo accionable; solo con `failed`. */
    error: text("error"),
    receivedAt: timestamp("received_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("message_status_orphan_wa_uq").on(t.waMessageId),
    index("message_status_orphan_received_idx").on(t.receivedAt),
  ]
);

/**
 * 008 — Adjuntos: archivo (imagen/video/audio/documento/sticker) copiado al
 * volumen local (`MEDIA_DIR`) o contenido estructurado (location/contacts) en
 * `payload`. Meta expira sus archivos (~30 días): el disco propio es la
 * fuente durable (constitución II: sin S3/R2).
 */
export const mediaAsset = pgTable(
  "media_asset",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: [
        "image",
        "video",
        "audio",
        "document",
        "sticker",
        "location",
        "contacts",
        // Mensaje con botones de respuesta rápida: sin archivo; `payload` = { body, buttons }. Columna de texto: sin migración.
        "interactive",
      ],
    }).notNull(),
    /** media id de Graph (entrantes/salientes subidos); NULL en location/contacts. */
    waMediaId: text("wa_media_id"),
    mimeType: text("mime_type"),
    fileName: text("file_name"),
    fileSize: integer("file_size"),
    caption: text("caption"),
    /** location {latitude, longitude, name?, address?} o contacts (subset). */
    payload: jsonb("payload"),
    /** Ruta relativa dentro de MEDIA_DIR; NULL si aún no descargado o no aplica. */
    storagePath: text("storage_path"),
    /** 048: el adjunto saliente ES un medio de la biblioteca (sin copia propia): el binario se sirve de allí. */
    libraryItemId: text("library_item_id"),
    fetchStatus: text("fetch_status", {
      enum: ["available", "pending", "failed"],
    })
      .notNull()
      .default("pending"),
    fetchError: text("fetch_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("media_asset_org_idx").on(t.organizationId, t.createdAt),
    index("media_asset_wa_media_idx").on(t.waMediaId),
  ]
);

/**
 * Módulo Medios — la biblioteca de imágenes y videos del negocio (como la de
 * WordPress): se suben desde el dispositivo o se traen de un enlace, y se
 * reutilizan por su URL. Aparte de `media_asset`, que es el adjunto de una
 * conversación: aquí no hay mensaje, hay un archivo que alguien quiso guardar.
 * El binario vive en `MEDIA_DIR/<org>/medios/<id>`.
 */
export const mediaLibraryItem = pgTable(
  "media_library_item",
  {
    id: text("id").primaryKey(), // prefix: 'med'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["image", "video", "document"] }).notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    source: text("source", { enum: ["upload", "url"] }).notNull(),
    /** El enlace del que se trajo, cuando `source = 'url'`. */
    sourceUrl: text("source_url"),
    /** Quién lo subió; se conserva el nombre aunque el usuario se borre. */
    createdBy: text("created_by"),
    /** 048: dónde vive el binario. `local` = MEDIA_DIR (siempre fue así); `r2` = Cloudflare R2 (conector opcional). */
    storage: text("storage", { enum: ["local", "r2"] }).notNull().default("local"),
    /** 048: la clave del objeto en R2; NULL en `local` (la ruta se deriva de la organización y el id). */
    storageKey: text("storage_key"),
    /** 048: `pending` = la subida directa se firmó pero aún no se confirmó (no se lista ni se envía). */
    status: text("status", { enum: ["pending", "ready"] }).notNull().default("ready"),
    /** Metadatos del ORIGINAL (los llena la optimización con `ffprobe`; NULL mientras no se haya medido). */
    durationMs: integer("duration_ms"),
    width: integer("width"),
    height: integer("height"),
    /**
     * Variante optimizada para WhatsApp (video < 16 MB, lado mayor ≤ 720 px, 30 fps, H.264 + AAC + faststart). Es un eje
     * APARTE de `status` (que solo dice si la subida se confirmó): `none` = sin variante (ni pedida), `processing` = en
     * cola o transcodificando, `ready` = lista para enviar, `failed` = no se pudo (ver `variant_error`).
     * Solo un medio `ready` puede tener variante: la limpieza de subidas sin confirmar (`status = 'pending'`) no la ve nunca.
     */
    variantStatus: text("variant_status", { enum: ["none", "processing", "ready", "failed"] }).notNull().default("none"),
    variantError: text("variant_error"),
    /** El binario de la variante vive aparte del original (`org/<org>/medios-wa/<id>`; ver `server/storage/keys.ts`). */
    variantStorageKey: text("variant_storage_key"),
    variantSizeBytes: integer("variant_size_bytes"),
    variantMimeType: text("variant_mime_type"),
    variantWidth: integer("variant_width"),
    variantHeight: integer("variant_height"),
    variantProcessedAt: timestamp("variant_processed_at"),
    /**
     * La cola de optimización (Paso 2): cuántas veces se reclamó el trabajo (máx. 3; también es la «ficha» con la que un
     * trabajo publica: si otro lo reclamó, el viejo ya no puede pisarlo), hasta cuándo es suyo (arrendamiento; vencido =
     * otra instancia puede recogerlo) y cuándo vuelve a poder intentarse tras un fallo transitorio.
     */
    variantAttempts: smallint("variant_attempts").notNull().default(0),
    variantLeaseUntil: timestamp("variant_lease_until"),
    variantNextAttemptAt: timestamp("variant_next_attempt_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("media_library_item_org_idx").on(t.organizationId, t.createdAt),
    // 0106 — Destino de las claves compuestas de las galerías: un medio solo se enlaza dentro de SU negocio.
    uniqueIndex("media_library_item_org_id_uq").on(t.organizationId, t.id),
    // Lo que el trabajo de optimización busca: solo lo que está en proceso.
    index("media_library_item_variant_processing_idx").on(t.variantStatus).where(sql`${t.variantStatus} = 'processing'`),
    check("media_library_item_size_pos", sql`${t.sizeBytes} > 0`),
    check("media_library_item_variant_status_ck", sql`${t.variantStatus} in ('none', 'processing', 'ready', 'failed')`),
    // El tope de WhatsApp (16 MB) protegido en la base, no solo en el código.
    check("media_library_item_variant_attempts_ck", sql`${t.variantAttempts} >= 0`),
    check("media_library_item_variant_size_ck", sql`${t.variantSizeBytes} is null or (${t.variantSizeBytes} > 0 and ${t.variantSizeBytes} <= 16777216)`),
    check("media_library_item_variant_needs_ready_ck", sql`${t.variantStatus} = 'none' or ${t.status} = 'ready'`),
    check(
      "media_library_item_variant_ready_ck",
      sql`${t.variantStatus} <> 'ready' or (${t.variantStorageKey} is not null and ${t.variantSizeBytes} is not null and ${t.variantMimeType} is not null)`
    ),
  ]
);

/**
 * 0106 — Galería de un servicio u oferta: hasta 6 medios de la biblioteca, en orden. Solo ENLAZA (el archivo no se
 * copia) y es aparte de la portada (`image_media_id`). Reglas protegidas en la base, no solo en el código:
 *  - tope de 6: `sort_order` entre 0 y 5 y único por servicio u oferta (no caben más filas);
 *  - un mismo medio no se repite en una galería (clave primaria);
 *  - aislamiento por negocio: las claves foráneas son COMPUESTAS `(organization_id, …)`, así que la base rechaza
 *    enlazar el servicio o el medio de otro negocio aunque el código se salte `scoped()`;
 *  - borrar el negocio, el servicio u oferta, o el medio borra el enlace (cascada). Borrar un medio en uso lo frena
 *    antes `usosDeMedio` (`src/server/medios/store.ts`); la cascada es la red de seguridad.
 * Un servicio ARCHIVADO (0104) conserva sus filas, pero no cuentan como uso del medio.
 * Reglas puras (tope, tipos, orden): `src/lib/salon/catalog-media.ts`.
 */
export const serviceMedia = pgTable(
  "service_media",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    serviceId: text("service_id").notNull(),
    mediaId: text("media_id").notNull(),
    /** Posición en la galería, 0..5 (0 = la primera). */
    sortOrder: smallint("sort_order").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.serviceId, t.mediaId] }),
    uniqueIndex("service_media_order_uq").on(t.serviceId, t.sortOrder),
    index("service_media_org_media_idx").on(t.organizationId, t.mediaId),
    check("service_media_order_ck", sql`${t.sortOrder} between 0 and 5`),
    foreignKey({
      name: "service_media_service_fk",
      columns: [t.organizationId, t.serviceId],
      foreignColumns: [service.organizationId, service.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "service_media_media_fk",
      columns: [t.organizationId, t.mediaId],
      foreignColumns: [mediaLibraryItem.organizationId, mediaLibraryItem.id],
    }).onDelete("cascade"),
  ]
);

/** Igual que `service_media`, para las ofertas. */
export const comboMedia = pgTable(
  "combo_media",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    comboId: text("combo_id").notNull(),
    mediaId: text("media_id").notNull(),
    /** Posición en la galería, 0..5 (0 = la primera). */
    sortOrder: smallint("sort_order").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.comboId, t.mediaId] }),
    uniqueIndex("combo_media_order_uq").on(t.comboId, t.sortOrder),
    index("combo_media_org_media_idx").on(t.organizationId, t.mediaId),
    check("combo_media_order_ck", sql`${t.sortOrder} between 0 and 5`),
    foreignKey({
      name: "combo_media_combo_fk",
      columns: [t.organizationId, t.comboId],
      foreignColumns: [combo.organizationId, combo.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "combo_media_media_fk",
      columns: [t.organizationId, t.mediaId],
      foreignColumns: [mediaLibraryItem.organizationId, mediaLibraryItem.id],
    }).onDelete("cascade"),
  ]
);

/**
 * 048 — El `media_id` de WhatsApp de un medio de la biblioteca, por número. Un `media_id` solo vale para el
 * `phone_number_id` que lo subió y Meta lo borra a los 30 días: se guarda 25 (margen de seguridad). Una fila por
 * (medio, número); reconectar otro número deja la fila vieja sin uso (no coincide) y la poda la borra.
 */
export const whatsappMediaCache = pgTable(
  "whatsapp_media_cache",
  {
    id: text("id").primaryKey(), // prefix: 'wmc'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    mediaItemId: text("media_item_id")
      .notNull()
      .references(() => mediaLibraryItem.id, { onDelete: "cascade" }),
    phoneNumberId: text("phone_number_id").notNull(),
    waMediaId: text("wa_media_id").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    uploadedAt: timestamp("uploaded_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("whatsapp_media_cache_item_phone_uq").on(t.mediaItemId, t.phoneNumberId),
    index("whatsapp_media_cache_org_exp_idx").on(t.organizationId, t.expiresAt),
  ]
);

export const metaCredentials = pgTable(
  "meta_credentials",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    wabaId: text("waba_id").notNull(),
    phoneNumberId: text("phone_number_id").notNull(),
    displayPhoneNumber: text("display_phone_number"),
    verifiedName: text("verified_name"),
    tokenCipher: text("token_cipher").notNull(),
    tokenIv: text("token_iv").notNull(),
    tokenTag: text("token_tag").notNull(),
    status: text("status", { enum: ["connected", "reconnect_required"] })
      .notNull()
      .default("connected"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("meta_credentials_org_uq").on(t.organizationId),
    // El webhook enruta por phone_number_id: debe ser único en la instancia.
    uniqueIndex("meta_credentials_phone_uq").on(t.phoneNumberId),
  ]
);

/**
 * 014 - Credenciales del canal de Instagram. Tabla explicita (no un jsonb
 * generico) porque unas credenciales tienen forma fija y conocida: asi
 * conservan tipado e indices. El token se cifra con los mismos helpers que el
 * de WhatsApp; un segundo mecanismo de cifrado seria un segundo mecanismo que
 * auditar.
 */
export const instagramCredentials = pgTable(
  "instagram_credentials",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** De donde vienen los mensajes: API unificada o app propia de Meta. */
    source: text("source", { enum: ["zernio", "meta"] }).notNull(),
    /** IG_ID del perfil profesional: por el enruta el webhook. */
    igUserId: text("ig_user_id").notNull(),
    /** Zernio: accountId de la cuenta conectada. Meta directo: null. */
    accountRef: text("account_ref"),
    username: text("username"),
    tokenCipher: text("token_cipher").notNull(),
    tokenIv: text("token_iv").notNull(),
    tokenTag: text("token_tag").notNull(),
    /**
     * 030 — Obsoleta: el secreto iba en claro. Nada la escribe; el arranque
     * la cifra en las columnas de abajo y la deja en nulo. Se quita en una
     * versión mayor (spec 030, D6).
     */
    webhookSecret: text("webhook_secret"),
    /** 030 — Secreto HMAC de las entregas de Zernio, cifrado como el token. */
    webhookSecretCipher: text("webhook_secret_cipher"),
    webhookSecretIv: text("webhook_secret_iv"),
    webhookSecretTag: text("webhook_secret_tag"),
    status: text("status", { enum: ["connected", "reconnect_required"] })
      .notNull()
      .default("connected"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("instagram_credentials_org_uq").on(t.organizationId),
    uniqueIndex("instagram_credentials_ig_user_uq").on(t.igUserId),
    index("instagram_credentials_account_ref_idx").on(t.accountRef),
  ]
);

/**
 * 017 — Credenciales del canal de Messenger: la página de Facebook y su token
 * de acceso, cifrado con el mismo AES-256-GCM que los demás. Tabla propia y
 * explícita, como la de Instagram: unas credenciales tienen forma fija y
 * conocida, y esconderlas en un jsonb perdería el tipado y los índices.
 */
export const messengerCredentials = pgTable(
  "messenger_credentials",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** De donde vienen los mensajes: API unificada o app propia de Meta. */
    source: text("source", { enum: ["zernio", "meta"] })
      .notNull()
      .default("meta"),
    /**
     * ID de la página de Facebook: por él enruta el webhook de Meta
     * (`entry[].id`). En modo Zernio puede no conocerse — ahí enruta
     * `account_ref` — así que es opcional.
     */
    pageId: text("page_id"),
    pageName: text("page_name"),
    /** Zernio: accountId de la cuenta conectada. Meta directo: null. */
    accountRef: text("account_ref"),
    tokenCipher: text("token_cipher").notNull(),
    tokenIv: text("token_iv").notNull(),
    tokenTag: text("token_tag").notNull(),
    /**
     * 030 — Obsoleta: el secreto iba en claro. Nada la escribe; el arranque
     * la cifra en las columnas de abajo y la deja en nulo. Se quita en una
     * versión mayor (spec 030, D6).
     */
    webhookSecret: text("webhook_secret"),
    /** 030 — Secreto HMAC de las entregas de Zernio, cifrado como el token. */
    webhookSecretCipher: text("webhook_secret_cipher"),
    webhookSecretIv: text("webhook_secret_iv"),
    webhookSecretTag: text("webhook_secret_tag"),
    status: text("status", { enum: ["connected", "reconnect_required"] })
      .notNull()
      .default("connected"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("messenger_credentials_org_uq").on(t.organizationId),
    uniqueIndex("messenger_credentials_page_uq").on(t.pageId),
    index("messenger_credentials_account_ref_idx").on(t.accountRef),
  ]
);

/**
 * 022 — Credenciales del canal de TikTok.
 *
 * TikTok no abre su API de mensajes a una app propia como hace Meta: llega por
 * la API unificada de Zernio. `source` existe, con un solo valor, para que una
 * fuente futura no pida otra migración (mismo patrón que
 * `messenger_credentials`).
 */
export const tiktokCredentials = pgTable(
  "tiktok_credentials",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    source: text("source", { enum: ["zernio"] }).notNull().default("zernio"),
    /** `accountId` de la cuenta en Zernio: por él enruta el webhook. */
    accountRef: text("account_ref").notNull(),
    /** Usuario de TikTok, solo para enseñarlo en Ajustes. */
    username: text("username"),
    tokenCipher: text("token_cipher").notNull(),
    tokenIv: text("token_iv").notNull(),
    tokenTag: text("token_tag").notNull(),
    /**
     * 030 — Obsoleta: el secreto iba en claro. Nada la escribe; el arranque
     * la cifra en las columnas de abajo y la deja en nulo. Se quita en una
     * versión mayor (spec 030, D6).
     */
    webhookSecret: text("webhook_secret"),
    /** 030 — Secreto HMAC de las entregas de Zernio, cifrado como el token. */
    webhookSecretCipher: text("webhook_secret_cipher"),
    webhookSecretIv: text("webhook_secret_iv"),
    webhookSecretTag: text("webhook_secret_tag"),
    status: text("status", { enum: ["connected", "reconnect_required"] })
      .notNull()
      .default("connected"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tiktok_credentials_org_uq").on(t.organizationId),
    uniqueIndex("tiktok_credentials_account_ref_uq").on(t.accountRef),
  ]
);

export const agentProfile = pgTable(
  "agent_profile",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    name: text("name").notNull().default("Asistente"),
    tone: text("tone"),
    instructions: text("instructions"),
    escalationRules: text("escalation_rules"),
    greeting: text("greeting"),
    /**
     * 0106 — Ritmo de respuesta por negocio. `null` = el valor del entorno (`AGENT_COALESCE_MS`,
     * `AGENT_PART_PAUSE_MS`, `AGENT_TYPING_INDICATOR`); ver `resolveAgentPacing` en `src/lib/agent/pacing.ts`.
     * Cuánto se espera a que el cliente termine su ráfaga antes de contestar (ms).
     */
    replyCoalesceMs: integer("reply_coalesce_ms"),
    /** Pausa entre los mensajes de una respuesta partida (ms). */
    replyPartPauseMs: integer("reply_part_pause_ms"),
    /** Mostrar «escribiendo…» mientras el agente prepara la respuesta (solo WhatsApp). */
    typingIndicator: boolean("typing_indicator"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_profile_org_uq").on(t.organizationId),
    // Los mismos rangos que `AGENT_PACING_LIMITS` (src/lib/agent/pacing.ts).
    check(
      "agent_profile_reply_coalesce_ck",
      sql`${t.replyCoalesceMs} is null or ${t.replyCoalesceMs} between 0 and 20000`
    ),
    check(
      "agent_profile_reply_part_pause_ck",
      sql`${t.replyPartPauseMs} is null or ${t.replyPartPauseMs} between 0 and 5000`
    ),
  ]
);

export const kbEntry = pgTable(
  "kb_entry",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["qa", "block"] }).notNull(),
    question: text("question"),
    answer: text("answer"),
    content: text("content"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("kb_org_idx").on(t.organizationId)]
);

export const template = pgTable(
  "template",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    language: text("language").notNull(),
    category: text("category").notNull(),
    body: text("body").notNull(),
    status: text("status", {
      enum: ["draft", "pending", "approved", "rejected"],
    })
      .notNull()
      .default("draft"),
    rejectionReason: text("rejection_reason"),
    waTemplateId: text("wa_template_id"),
    /** Botones de respuesta rápida que Meta aprobó con la plantilla (`[{ text }]`, en orden). NULL = sin botones. */
    buttons: jsonb("buttons"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("template_org_name_lang_uq").on(
      t.organizationId,
      t.name,
      t.language
    ),
  ]
);

export const agentTestRun = pgTable(
  "agent_test_run",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["running", "done", "failed"] })
      .notNull()
      .default("running"),
    score: integer("score"),
    error: text("error"),
    /**
     * Bloque 2 — Corrida «de anuncio»: el flujo de anuncio que se simuló (sus conversaciones `is_test` se
     * comportan como si hubieran llegado por ese anuncio). Se copia el `source_id` y el titular por si el flujo
     * se borra después: el historial sigue diciendo qué se probó. NULL = corrida normal.
     */
    adFlowId: text("ad_flow_id"),
    adSourceId: text("ad_source_id"),
    adHeadline: text("ad_headline"),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
  },
  (t) => [
    // Lock de concurrencia en BD: máximo 1 corrida activa por organización.
    uniqueIndex("test_run_org_running_uq")
      .on(t.organizationId)
      .where(sql`${t.status} = 'running'`),
    index("test_run_org_idx").on(t.organizationId, t.startedAt),
  ]
);

/**
 * Números que el agente de IA ignora: ni el agente incluido ni el cerebro externo contestan a estas personas
 * (familia, proveedores, números personales). El mensaje sigue entrando a la Bandeja y a las automatizaciones.
 *
 * Es la fuente de verdad: se consulta al evaluar cada turno y NO toca `contact.ai_paused`, así que quitar un número de
 * la lista surte efecto de inmediato y no deja ninguna pausa colgada.
 *
 * `key` es lo que se compara, ya normalizado: el teléfono en dígitos con código de país (521→52, sin «+») o, para
 * quien no tiene teléfono, su identidad cruda (`bsuid:…`, `ig:…`, `fb:…`, `tt:…`). Por eso lleva `channel`: la misma
 * llave no significa lo mismo en dos canales.
 */
export const ignoredNumber = pgTable(
  "ignored_number",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    channel: text("channel", { enum: ["whatsapp", "instagram", "messenger", "tiktok"] })
      .notNull()
      .default("whatsapp"),
    key: text("key").notNull(),
    /** Nota opcional para recordar quién es («Mamá», «Proveedor de harina»). */
    label: text("label"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    /** Quién la agregó. Si esa cuenta se elimina, la entrada se conserva. */
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("ignored_number_org_channel_key_uq").on(t.organizationId, t.channel, t.key),
    check("ignored_number_key_nonempty", sql`length(trim(${t.key})) > 0`),
    check("ignored_number_label_len", sql`${t.label} is null or length(${t.label}) <= 80`),
  ]
);

/* ============================================================
 * 015 — Motor de agenda (detrás de la bandera AGENDA)
 *
 * Las tablas se crean SIEMPRE, encendida o apagada la bandera: una tabla
 * vacía es inerte, y a cambio todas las instancias del mundo comparten la
 * misma estructura y la misma cadena de migraciones (ADR-001).
 * ============================================================ */

/** Configuración de la agenda del negocio: una fila por organización. */
export const calendarSettings = pgTable(
  "calendar_settings",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** `{"mon":[{"start":"09:00","end":"18:00"}]}` — hora de PARED, no UTC. */
    weeklyHours: jsonb("weekly_hours").notNull(),
    slotMinutes: integer("slot_minutes").notNull().default(30),
    bufferMinutes: integer("buffer_minutes").notNull().default(0),
    minNoticeHours: integer("min_notice_hours").notNull().default(2),
    maxDaysAhead: integer("max_days_ahead").notNull().default(7),
    timezone: text("timezone").notNull().default("America/Mexico_City"),
    /**
     * Cómo se entrega la reunión. `enlace-fijo` no habla con nadie: es el
     * default y la razón de que encender la agenda no exija terceros.
     * Un fork agrega el suyo al catálogo del código sin tocar esta columna.
     */
    connector: text("connector").notNull().default("enlace-fijo"),
    /** Sala fija del conector `enlace-fijo`; null ⇒ citas sin link. */
    meetingLink: text("meeting_link"),
    /**
     * Paso 3 — Publicar las citas en el Google Calendar conectado, sea cual sea el conector de entrega
     * (Meet solo con el conector `google`). Conector opcional: apagado por defecto.
     */
    googleSync: boolean("google_sync").notNull().default(false),
    /** Incluir el teléfono del cliente en la descripción del evento (privacidad: apagado por defecto). */
    googleSyncPhone: boolean("google_sync_phone").notNull().default(false),
    /**
     * Paso 4 — Tener en cuenta lo ocupado en el Google Calendar conectado: un barrido lee los eventos y los
     * guarda como bloqueos (`booking.busy_source = 'google'`). La disponibilidad sigue leyendo SOLO la base.
     * Apagado por defecto.
     */
    googleBusy: boolean("google_busy").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("calendar_settings_org_uq").on(t.organizationId)]
);

/**
 * 0119 — Tipo de evento (enlaces de reserva, estilo Calendly): lo que un visitante puede reservar desde un enlace
 * público. Una organización tiene los que quiera (multi-rubro: una consulta, una clase, una llamada…). NO reemplaza
 * al servicio del catálogo: puede apuntar a uno (`service_id`) para heredar quién lo da, o ir solo.
 *
 * Las reglas de tiempo (duración, respiro antes y después, aviso mínimo, ventana, tope diario) son del evento; el
 * horario del negocio, los turnos, los bloqueos y los cupos siguen siendo los del motor de agenda. El cobro
 * (`pricing_mode`/`price_cents`) solo se GUARDA aquí: el checkout y el bloqueo de cupo son del Paso 4.
 */
export const eventType = pgTable(
  "event_type",
  {
    id: text("id").primaryKey(), // prefix: 'evt'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Parte de la URL pública (`/reservar/<org>/<slug>`); único dentro de la organización. */
    slug: text("slug").notNull(),
    description: text("description"),
    /** Etiqueta visual `#rrggbb` (opcional). */
    color: text("color"),
    status: text("status", { enum: ["active", "paused"] }).notNull().default("active"),
    modality: text("modality", { enum: ["in_person", "video_call", "call_whatsapp"] }).notNull().default("in_person"),
    /** Presencial: sede, dirección o referencia. */
    locationText: text("location_text"),
    /** Videollamada: sala fija. Sin ella se usa el conector de reuniones del negocio (Meet, Zoom…). */
    meetingUrl: text("meeting_url"),
    /** Llamada: el teléfono desde el que se llama o al que se llama (texto libre para mostrar). */
    callPhone: text("call_phone"),
    durationMinutes: integer("duration_minutes").notNull().default(30),
    bufferBeforeMinutes: integer("buffer_before_minutes").notNull().default(0),
    bufferAfterMinutes: integer("buffer_after_minutes").notNull().default(0),
    minNoticeMinutes: integer("min_notice_minutes").notNull().default(120),
    maxAdvanceDays: integer("max_advance_days").notNull().default(30),
    /** Tope de reservas por día (del negocio) de ESTE evento; null = sin tope. */
    dailyBookingLimit: integer("daily_booking_limit"),
    /** `auto`: cualquiera habilitado y libre (con las reglas de cupos); `specific`: solo `staff_id`. */
    assignmentMode: text("assignment_mode", { enum: ["auto", "specific"] }).notNull().default("auto"),
    staffId: text("staff_id").references(() => staff.id, { onDelete: "set null" }),
    /** Opcional: servicio del catálogo del que hereda quién lo da (y para qué se agenda). */
    serviceId: text("service_id").references(() => service.id, { onDelete: "set null" }),
    /** Paso 4: `free`, `deposit` (anticipo) o `full_payment`. En el Paso 1 solo se guarda. */
    pricingMode: text("pricing_mode", { enum: ["free", "deposit", "full_payment"] }).notNull().default("free"),
    priceCents: integer("price_cents").notNull().default(0),
    currency: text("currency").notNull().default("PEN"),
    /** Paso 2: el formulario dinámico (lista ordenada de preguntas con reglas condicionales); ver `lib/event-form.ts`. */
    questions: jsonb("questions").$type<EventQuestion[]>().notNull().default(sql`'[]'::jsonb`),
    /** Paso 3 — Autogestión: ¿el cliente puede cancelar / reprogramar desde su enlace? */
    allowClientCancel: boolean("allow_client_cancel").notNull().default(true),
    allowClientReschedule: boolean("allow_client_reschedule").notNull().default(true),
    /** Paso 3 — Hasta cuántos minutos ANTES de la cita puede cancelar o reprogramar solo (0 = hasta que empiece). */
    selfServiceCutoffMinutes: integer("self_service_cutoff_minutes").notNull().default(1440),
    /** Paso 4 — Cómo pagar (texto libre que ve el cliente: Yape, transferencia, enlace de pago…). Obligatorio si el evento cobra. */
    paymentInstructions: text("payment_instructions"),
    /** Paso 4 — Cuántos minutos se le retiene el hueco mientras paga. */
    paymentHoldMinutes: integer("payment_hold_minutes").notNull().default(15),
    /** Paso B — portada opcional del evento: una imagen de la biblioteca de Medios. Si el medio se borra, queda sin portada. */
    coverMediaId: text("cover_media_id").references(() => mediaLibraryItem.id, { onDelete: "set null" }),
    /** Paso C — días y franjas propios del evento (se cruzan con el horario del negocio). null = usa el del negocio. */
    customHours: jsonb("custom_hours").$type<Partial<Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", { start: string; end: string }[]>>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("event_type_org_slug_uq").on(t.organizationId, t.slug),
    index("event_type_org_idx").on(t.organizationId, t.status),
    check("event_type_status_ck", sql`${t.status} in ('active', 'paused')`),
    check("event_type_modality_ck", sql`${t.modality} in ('in_person', 'video_call', 'call_whatsapp')`),
    check("event_type_assignment_ck", sql`${t.assignmentMode} in ('auto', 'specific')`),
    check("event_type_pricing_ck", sql`${t.pricingMode} in ('free', 'deposit', 'full_payment')`),
    check("event_type_duration_ck", sql`${t.durationMinutes} between 5 and 480`),
    check(
      "event_type_buffers_ck",
      sql`${t.bufferBeforeMinutes} between 0 and 240 and ${t.bufferAfterMinutes} between 0 and 240`
    ),
    check("event_type_notice_ck", sql`${t.minNoticeMinutes} between 0 and 43200`),
    check("event_type_advance_ck", sql`${t.maxAdvanceDays} between 1 and 365`),
    check("event_type_selfservice_ck", sql`${t.selfServiceCutoffMinutes} between 0 and 43200`),
    check("event_type_hold_ck", sql`${t.paymentHoldMinutes} between 5 and 120`),
    check("event_type_daily_ck", sql`${t.dailyBookingLimit} is null or ${t.dailyBookingLimit} between 1 and 200`),
    check(
      "event_type_price_ck",
      sql`${t.priceCents} >= 0 and (${t.pricingMode} = 'free' or ${t.priceCents} > 0) and (${t.pricingMode} <> 'free' or ${t.priceCents} = 0)`
    ),
  ]
);

/**
 * 0125 — Página de negocio (Etapa 1): el escaparate público de la organización, UNA por negocio. Solo guarda lo que el
 * negocio ELIGE mostrar (qué eventos y en qué orden, qué imágenes, qué personas, textos y enlaces); lo demás (nombre,
 * horario, precios, duración) se lee en vivo de Lía al pintar, así nunca queda desactualizado ni inventado.
 *
 * Las listas de ids (`cover_media_ids`, `item_ids`, `staff_ids`) son jsonb ordenados SIN llave foránea: se validan
 * contra la organización al guardar y se filtran al leer (lo borrado simplemente deja de aparecer).
 */
export const businessPage = pgTable(
  "business_page",
  {
    id: text("id").primaryKey(), // prefix: 'bpg'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Parte de la URL pública (`/negocio/<slug>`); único en toda la plataforma, siempre en minúsculas. */
    slug: text("slug").notNull(),
    /** Nace en pausa: nadie ve la página hasta que el negocio la activa. */
    status: text("status", { enum: ["active", "paused"] }).notNull().default("paused"),
    tagline: text("tagline"),
    coverMediaIds: jsonb("cover_media_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Eventos con calendario que se ofrecen, en el orden en que se muestran. */
    itemIds: jsonb("item_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Profesionales visibles, en orden. Vacío = no se muestra el equipo. */
    staffIds: jsonb("staff_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    aboutText: text("about_text"),
    policiesText: text("policies_text"),
    addressText: text("address_text"),
    mapUrl: text("map_url"),
    phone: text("phone"),
    whatsapp: text("whatsapp"),
    email: text("email"),
    socials: jsonb("socials").$type<Partial<Record<"instagram" | "facebook" | "tiktok" | "youtube" | "website", string>>>().notNull().default(sql`'{}'::jsonb`),
    /** 0126 — Normas de salud y seguridad: ids de opciones rápidas + textos propios. */
    healthRules: jsonb("health_rules").$type<{ keys: string[]; custom: string[] }>().notNull().default(sql`'{"keys":[],"custom":[]}'::jsonb`),
    /** 0126 — Comodidades del local, con la misma forma. */
    amenities: jsonb("amenities").$type<{ keys: string[]; custom: string[] }>().notNull().default(sql`'{"keys":[],"custom":[]}'::jsonb`),
    /** 0126 — Galería de trabajos: imágenes de Medios, en orden (sin FK; se validan al guardar y se filtran al leer). */
    workMediaIds: jsonb("work_media_ids").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Bloques apagados a propósito (aunque tengan datos). */
    hiddenBlocks: jsonb("hidden_blocks").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("business_page_org_uq").on(t.organizationId),
    uniqueIndex("business_page_slug_uq").on(t.slug),
    check("business_page_status_ck", sql`${t.status} in ('active', 'paused')`),
  ]
);

/**
 * Paso 3 — Historial de cambios de una cita por enlace (quién y cuándo la creó, movió o canceló). Solo se agrega:
 * nunca se edita ni se borra una fila (se va con la cita). Todo por `organization_id`.
 */
export const bookingChange = pgTable(
  "booking_change",
  {
    id: text("id").primaryKey(), // prefix: 'bkc'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    bookingId: text("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["created", "rescheduled", "cancelled"] }).notNull(),
    /** Quién lo hizo: el cliente desde su enlace, o el equipo. */
    actor: text("actor", { enum: ["client", "team", "system"] }).notNull(),
    /** Horario anterior y nuevo (instantes UTC); `created` solo lleva el nuevo, `cancelled` solo el anterior. */
    fromAt: timestamp("from_at"),
    toAt: timestamp("to_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("booking_change_booking_idx").on(t.organizationId, t.bookingId, t.createdAt),
    check("booking_change_kind_ck", sql`${t.kind} in ('created', 'rescheduled', 'cancelled')`),
    check("booking_change_actor_ck", sql`${t.actor} in ('client', 'team', 'system')`),
  ]
);

/**
 * Paso 4 — El cobro de una reserva por enlace (una fila por cita): monto, moneda, modalidad (`deposit` anticipo o
 * `full_payment`), estado y referencia (comprobante). Hoy el único proveedor es `manual` (el negocio cobra por su
 * cuenta y confirma el pago); el contrato (`confirmBookingPayment`) es el mismo que usaría una pasarela. Solo lo
 * escribe `src/server/agenda/booking-payment.ts`. Todo por `organization_id`.
 */
export const bookingPayment = pgTable(
  "booking_payment",
  {
    id: text("id").primaryKey(), // prefix: 'bpm'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    bookingId: text("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["manual"] }).notNull().default("manual"),
    mode: text("mode", { enum: ["deposit", "full_payment"] }).notNull(),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    /** `pending` esperando el pago · `paid` confirmado · `failed` rechazado · `expired` venció el hold · `cancelled` la reserva se canceló. */
    status: text("status", { enum: ["pending", "paid", "failed", "expired", "cancelled"] }).notNull().default("pending"),
    /** Referencia del cobro (n.º de operación, comprobante…), la escribe quien confirma. */
    reference: text("reference"),
    /** Quién lo confirmó: `team` (a mano) o `system` (una pasarela). */
    confirmedBy: text("confirmed_by", { enum: ["team", "system"] }),
    paidAt: timestamp("paid_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("booking_payment_booking_uq").on(t.bookingId),
    index("booking_payment_org_idx").on(t.organizationId, t.status),
    check("booking_payment_mode_ck", sql`${t.mode} in ('deposit', 'full_payment')`),
    check("booking_payment_status_ck", sql`${t.status} in ('pending', 'paid', 'failed', 'expired', 'cancelled')`),
    check("booking_payment_amount_ck", sql`${t.amountCents} > 0`),
  ]
);

/**
 * La cita. Una sola tabla para sesiones y bloqueos manuales: un bloqueo es
 * una cita sin contacto que ocupa agenda igual.
 */
export const booking = pgTable(
  "booking",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["session", "block"] })
      .notNull()
      .default("session"),
    status: text("status", {
      enum: ["agendada", "realizada", "no_show", "cancelada", "pendiente_pago"],
    })
      .notNull()
      .default("agendada"),
    /**
     * Paso 4 — Hasta cuándo se le retiene el hueco a una reserva `pendiente_pago`. Vencido, el barrido la cancela y el hueco
     * vuelve a estar libre (y mientras tanto la disponibilidad ya lo ignora). null = no está pendiente de pago.
     */
    holdExpiresAt: timestamp("hold_expires_at"),
    source: text("source", { enum: ["manual", "ai", "booking_link"] })
      .notNull()
      .default("manual"),
    /** 0119 — Enlaces de reserva: el tipo de evento con el que se reservó (null = cita de siempre). Si se borra, la cita se conserva. */
    eventTypeId: text("event_type_id").references(() => eventType.id, { onDelete: "set null" }),
    /** Paso 2: las respuestas del formulario del evento (foto legible de cada respuesta visible); null = sin formulario. */
    formAnswers: jsonb("form_answers").$type<FormAnswerItem[]>(),
    contactId: text("contact_id").references(() => contact.id, {
      onDelete: "cascade",
    }),
    conversationId: text("conversation_id").references(() => conversation.id, {
      onDelete: "set null",
    }),
    leadId: text("lead_id").references(() => lead.id, { onDelete: "set null" }),
    /** Instante UTC. El horario semanal es de pared; esto ya está resuelto. */
    scheduledAt: timestamp("scheduled_at").notNull(),
    /** Capturada al crear: cambiar la configuración no reescribe el pasado. */
    durationMinutes: integer("duration_minutes").notNull(),
    /**
     * Con qué conector nació la ENTREGA. Reprogramar y cancelar hablan con
     * ESTE, no con el activo: si el negocio cambia de proveedor, las citas ya
     * confirmadas siguen viviendo donde se crearon.
     */
    connector: text("connector"),
    /** Id de la reunión/evento en el proveedor; null en `enlace-fijo`. */
    externalRef: text("external_ref"),
    /**
     * El link que se le dio al cliente. Se COPIA, no se lee de la
     * configuración: la cita es un hecho histórico, no una vista del presente.
     */
    meetingLink: text("meeting_link"),
    /**
     * El proveedor falló al crear la reunión. La cita existe igual —un tercero
     * caído no cuesta la conversión— y el operador reintenta desde "Citas".
     */
    linkPending: boolean("link_pending").notNull().default(false),
    /** Conversación del Laboratorio: jamás llama a un conector real. */
    isTest: boolean("is_test").notNull().default(false),
    notes: text("notes"),
    /**
     * Silla / profesional que atiende (módulo SALON). Null = sin asignar: es
     * lo que crean el agente y el flujo de siempre. Al borrar al profesional,
     * la cita queda sin asignar en vez de desaparecer.
     */
    staffId: text("staff_id").references(() => staff.id, { onDelete: "set null" }),
    /** Módulo SALON: el servicio u oferta para el que se agendó (uno de los dos, o ninguno). */
    serviceId: text("service_id").references(() => service.id, { onDelete: "set null" }),
    comboId: text("combo_id").references(() => combo.id, { onDelete: "set null" }),
    /**
     * Cuándo se confirmó la asistencia (a mano desde la agenda, o por el flujo cuando el cliente responde que
     * sí). null = sin confirmar. Reprogramar la cita la limpia: la hora nueva hay que confirmarla de nuevo.
     */
    confirmedAt: timestamp("confirmed_at"),
    /**
     * Paso 3 — Publicación de la cita en el Google Calendar del negocio (`calendar_settings.google_sync`),
     * aparte de Meet. `calendar_event_id`: el evento que la refleja (id determinista por cita). Estado:
     * null = no aplica (sincronización apagada, bloqueo o cita de prueba); `pending` por enviar;
     * `synced` al día; `error` falló (se reintenta con espera creciente hasta agotar intentos).
     * `calendar_sync_next_at` es a la vez cuándo toca el próximo intento y la «versión» del pedido: quien
     * termina un intento solo escribe si sigue siendo la misma (un cambio a mitad vuelve a pedir).
     */
    calendarEventId: text("calendar_event_id"),
    /**
     * Mejora 2 — En QUÉ calendario de Google vive el evento de la cita (el de la publicación o el de Meet).
     * Al cambiar el calendario de publicación, la sincronización lo mueve (`events.move`) del que dice aquí
     * al nuevo. null = la cita no tiene evento.
     */
    calendarEventCalendarId: text("calendar_event_calendar_id"),
    calendarSyncStatus: text("calendar_sync_status", { enum: ["pending", "synced", "error"] }),
    calendarSyncAttempts: integer("calendar_sync_attempts").notNull().default(0),
    calendarSyncNextAt: timestamp("calendar_sync_next_at"),
    calendarSyncedAt: timestamp("calendar_synced_at"),
    calendarSyncError: text("calendar_sync_error"),
    /**
     * Paso 4 — De dónde salió un BLOQUEO: null = lo puso alguien en Vocero; `google` = lo ocupado en el
     * Google Calendar conectado (`calendar_settings.google_busy`). Los de Google los escribe y borra SOLO
     * `src/server/agenda/calendar-busy/`; desde Vocero no se mueven ni se quitan (se cambian en Google).
     */
    busySource: text("busy_source", { enum: ["google"] }),
    /**
     * Mejora 1 — La cita choca con lo ocupado en el Google Calendar conectado: el tramo de Google que se le
     * pisa (null = sin choque). Lo escribe SOLO la lectura de lo ocupado (`calendar-busy/sync.ts`); la cita
     * nunca se cancela ni se mueve por esto. Reprogramar la limpia (la hora nueva ya se validó libre).
     */
    googleConflictStart: timestamp("google_conflict_start"),
    googleConflictEnd: timestamp("google_conflict_end"),
    /**
     * 0111 — Cuántas veces el AGENTE de IA movió esta cita (tope `MAX_REPROGRAMACIONES_AGENTE` en
     * `src/lib/agent/agenda-guard.ts`: a la tercera, handoff). Mover desde el panel o el bot no suma.
     */
    agentReschedules: integer("agent_reschedules").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("booking_org_when_idx").on(t.organizationId, t.scheduledAt),
    // El barrido de la sincronización: solo las filas con algo pendiente.
    index("booking_calendar_sync_due_idx")
      .on(t.calendarSyncNextAt)
      .where(sql`${t.calendarSyncStatus} in ('pending', 'error') and ${t.calendarSyncNextAt} is not null`),
    index("booking_org_staff_idx").on(t.organizationId, t.staffId, t.scheduledAt),
    index("booking_org_status_idx").on(t.organizationId, t.status),
    // Paso 4: el barrido de holds vencidos mira solo las pendientes de pago.
    index("booking_hold_due_idx").on(t.holdExpiresAt).where(sql`${t.status} = 'pendiente_pago'`),
    /**
     * Anti doble-booking ATÓMICO. La re-validación al confirmar deja una
     * ventana entre leer y escribir; esto la cierra en la BASE: dos
     * confirmaciones simultáneas del mismo instante no pueden ganar las dos, y
     * la perdedora recibe un 23505 que el servicio traduce a `slot_taken` con
     * alternativas frescas. Las citas de prueba quedan fuera: no consumen la
     * agenda real.
     */
    uniqueIndex("booking_org_active_slot_uq")
      // Multicupo (módulo SALON): único por instante Y silla. `coalesce` hace
      // que las citas sin asignar (staff_id null) sigan chocando entre sí como
      // antes (un NULL normal nunca choca): quien no asigna sillas no nota el
      // cambio.
      .on(t.organizationId, t.scheduledAt, sql`coalesce(${t.staffId}, '')`)
      .where(
        // Paso 4: lo ocupado en Google no entra en el índice. Es un reflejo, no una reserva: puede empezar a
        // la misma hora que una cita o un bloqueo propio y no debe impedirlo ni chocar con ellos.
        // Paso 4: una reserva `pendiente_pago` también retiene el hueco (hasta que vence o se cancela).
        sql`${t.status} in ('agendada','realizada','pendiente_pago') and ${t.isTest} = false and ${t.busySource} is null`
      ),
  ]
);

/**
 * La memoria de lo ofrecido. Es lo que hace verificable el requisito
 * innegociable: sin fila aquí, no hay reserva.
 *
 * Vive en el CRM y no en quien conduce la conversación porque Vocero promete
 * "conecta TU propio cerebro": con la garantía del lado del cliente, cualquier
 * cerebro podría reservar un instante que jamás se ofreció y el CRM lo
 * aceptaría.
 */
export const offeredSlot = pgTable(
  "offered_slot",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    startUtc: timestamp("start_utc").notNull(),
    /** La etiqueta EXACTA que se le mostró al cliente. */
    label: text("label").notNull(),
    /**
     * 0105 (Etapa 2.2) — Para QUÉ cita se calculó el hueco: su servicio u oferta, su duración real y su
     * profesional (si se pidió). Reservarlo usa esto, no lo que diga el modelo en el turno de la reserva. Todo
     * nulo en una oferta sin servicio (franja estándar) o anterior a la 0105.
     */
    serviceId: text("service_id").references(() => service.id, { onDelete: "set null" }),
    comboId: text("combo_id").references(() => combo.id, { onDelete: "set null" }),
    durationMinutes: integer("duration_minutes"),
    staffId: text("staff_id").references(() => staff.id, { onDelete: "set null" }),
    offeredAt: timestamp("offered_at").notNull().defaultNow(),
  },
  (t) => [index("offered_slot_conv_idx").on(t.conversationId, t.startUtc)]
);

/**
 * Credenciales del conector Zoom (app Server-to-Server del propio negocio).
 * Tabla explícita como las de WhatsApp e Instagram: unas credenciales tienen
 * forma fija y conocida, y así conservan tipado e índices. El secreto se cifra
 * con los mismos helpers; un segundo mecanismo sería otro que auditar.
 */
export const zoomCredentials = pgTable(
  "zoom_credentials",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    clientId: text("client_id").notNull(),
    secretCipher: text("secret_cipher").notNull(),
    secretIv: text("secret_iv").notNull(),
    secretTag: text("secret_tag").notNull(),
    /** `error` SE ESCRIBE cuando el proveedor rechaza la autenticación. */
    status: text("status", { enum: ["connected", "error"] })
      .notNull()
      .default("connected"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("zoom_credentials_org_uq").on(t.organizationId)]
);

/**
 * Credenciales del conector Google (Calendar + Meet), de la app de Google
 * Cloud del propio negocio. DOS secretos cifrados: el client secret y el
 * refresh token pegado una sola vez.
 */
export const googleCredentials = pgTable(
  "google_credentials",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /**
     * Paso 3 — De dónde salió la conexión: `oauth` (botón «Conectar con Google», con la app OAuth de la
     * instancia: su secreto vive en `GOOGLE_OAUTH_CLIENT_SECRET` y NO se copia aquí) o `manual` (Avanzado:
     * el negocio pega las credenciales de su propia app).
     */
    source: text("source", { enum: ["oauth", "manual"] }).notNull().default("manual"),
    clientId: text("client_id").notNull(),
    clientSecretCipher: text("client_secret_cipher"),
    clientSecretIv: text("client_secret_iv"),
    clientSecretTag: text("client_secret_tag"),
    refreshTokenCipher: text("refresh_token_cipher").notNull(),
    refreshTokenIv: text("refresh_token_iv").notNull(),
    refreshTokenTag: text("refresh_token_tag").notNull(),
    /** Mejora 2 — El calendario donde se PUBLICAN las citas (y se crea el Meet). `primary` = el principal. */
    calendarId: text("calendar_id").notNull().default("primary"),
    /** Su nombre, para mostrarlo sin preguntarle a Google. null = el principal / sin elegir. */
    calendarSummary: text("calendar_summary"),
    /**
     * Mejora 2 — Los calendarios que se LEEN como ocupado (hasta 10), `[{ id, summary }]`. null = el mismo
     * calendario donde se publica (lo de siempre).
     */
    busyCalendars: jsonb("busy_calendars").$type<{ id: string; summary: string }[]>(),
    /**
     * Mejora 2 — Los permisos que Google concedió en la última conexión OAuth (separados por espacio). null =
     * se desconoce (conexión anterior a la Mejora 2 o modo Avanzado). Decide si se puede ofrecer el selector.
     */
    grantedScopes: text("granted_scopes"),
    status: text("status", { enum: ["connected", "error"] })
      .notNull()
      .default("connected"),
    /** La cuenta que autorizó (OAuth), para mostrar «Conectado como …». */
    accountEmail: text("account_email"),
    connectedAt: timestamp("connected_at"),
    /** Último error de Google (sin secretos) y última llamada correcta: el estado que ve Ajustes. */
    lastError: text("last_error"),
    lastOkAt: timestamp("last_ok_at"),
    /**
     * Paso 4 — La lectura de lo ocupado (Google → bloqueos). `busy_status`: null = nunca leída; `ok`;
     * `error` (falló, se reintenta sola; los bloqueos ya guardados se quedan); `needs_reconnect` (Google no
     * dio permiso para leer: se pausa hasta reconectar). `busy_next_at`: cuándo toca la próxima lectura.
     */
    busyStatus: text("busy_status", { enum: ["ok", "error", "needs_reconnect"] }),
    busySyncedAt: timestamp("busy_synced_at"),
    busyError: text("busy_error"),
    busyAttempts: integer("busy_attempts").notNull().default(0),
    busyNextAt: timestamp("busy_next_at"),
    /** Cuántos tramos ocupados quedaron guardados en la última lectura. */
    busyBlocks: integer("busy_blocks").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("google_credentials_org_uq").on(t.organizationId)]
);

/**
 * Mejora 3 — El Google Calendar de UN profesional (solo LECTURA: `calendar.events.readonly`), conectado con
 * el enlace de 24 h (`staff_calendar_invite`) sin necesidad de usuario en Vocero. Lo ocupado en su calendario
 * bloquea SOLO a ese profesional (`booking.busy_source = 'google'` con `staff_id`). Siempre con la app OAuth
 * de la instancia: aquí solo va el refresh token cifrado. Una fila por profesional; se va con él.
 */
export const staffGoogleConnection = pgTable(
  "staff_google_connection",
  {
    id: text("id").primaryKey(), // prefix: 'sgc'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    refreshTokenCipher: text("refresh_token_cipher").notNull(),
    refreshTokenIv: text("refresh_token_iv").notNull(),
    refreshTokenTag: text("refresh_token_tag").notNull(),
    accountEmail: text("account_email"),
    grantedScopes: text("granted_scopes"),
    status: text("status", { enum: ["connected", "error"] }).notNull().default("connected"),
    connectedAt: timestamp("connected_at"),
    lastError: text("last_error"),
    lastOkAt: timestamp("last_ok_at"),
    /** La lectura de lo ocupado, como en `google_credentials` (Paso 4). */
    busyStatus: text("busy_status", { enum: ["ok", "error", "needs_reconnect"] }),
    busySyncedAt: timestamp("busy_synced_at"),
    busyError: text("busy_error"),
    busyAttempts: integer("busy_attempts").notNull().default(0),
    busyNextAt: timestamp("busy_next_at"),
    busyBlocks: integer("busy_blocks").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("staff_google_connection_staff_uq").on(t.organizationId, t.staffId)]
);

/**
 * Mejora 3 — El enlace de 24 h para que un profesional conecte su Google Calendar. Se guarda SOLO el hash
 * (SHA-256) del enlace: quien lee la base no puede usarlo. Uso único; generar otro revoca el anterior.
 */
export const staffCalendarInvite = pgTable(
  "staff_calendar_invite",
  {
    id: text("id").primaryKey(), // prefix: 'sci'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    usedAt: timestamp("used_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("staff_calendar_invite_token_uq").on(t.tokenHash),
    index("staff_calendar_invite_staff_idx").on(t.organizationId, t.staffId),
  ]
);

/**
 * Mejora 4 — Un canal de avisos (`events.watch`) de Google sobre UN calendario que Vocero lee: el del negocio
 * (`staff_id` null; uno por calendario de `busy_calendars`) o el de un profesional (Mejora 3). El aviso solo
 * DISPARA la lectura de siempre (Paso 4 / Mejora 3); el barrido de 5 min sigue de respaldo.
 *
 * `status`: `pending` (pedido a Google, sin respuesta aún), `active` (Google lo confirmó: `resource_id` y
 * `expires_at`) o `failed` (Google lo rechazó: se reintenta en `next_attempt_at`). El token del canal NO se
 * guarda: es un HMAC del `channel_id` (`src/lib/google-watch.ts`).
 */
export const googleWatchChannel = pgTable(
  "google_watch_channel",
  {
    id: text("id").primaryKey(), // prefix: 'gwc'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    staffId: text("staff_id").references(() => staff.id, { onDelete: "cascade" }),
    calendarId: text("calendar_id").notNull(),
    channelId: text("channel_id").notNull(),
    resourceId: text("resource_id"),
    status: text("status", { enum: ["pending", "active", "failed"] }).notNull().default("pending"),
    expiresAt: timestamp("expires_at"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at"),
    lastError: text("last_error"),
    lastNotifiedAt: timestamp("last_notified_at"),
    lastMessageNumber: text("last_message_number"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("google_watch_channel_channel_uq").on(t.channelId),
    index("google_watch_channel_source_idx").on(t.organizationId, t.staffId),
  ]
);

export const agentTestCase = pgTable(
  "agent_test_case",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    runId: text("run_id")
      .notNull()
      .references(() => agentTestRun.id, { onDelete: "cascade" }),
    persona: text("persona").notNull(),
    conversationId: text("conversation_id").references(() => conversation.id, {
      onDelete: "set null",
    }),
    transcript: jsonb("transcript"),
    veredicto: text("veredicto", { enum: ["verde", "amarillo", "rojo"] }),
    hallazgos: jsonb("hallazgos"),
    status: text("status", {
      enum: ["pending", "running", "done", "judge_failed"],
    })
      .notNull()
      .default("pending"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("test_case_run_idx").on(t.runId)]
);

/* ============================================================
 * 016 — Atribución de anuncios y Conversions API
 * (detrás de la bandera ATRIBUCION)
 * ============================================================ */

/**
 * De qué anuncio vino una conversación. El primer referral gana: el UNIQUE de
 * abajo es lo que vuelve idempotente la captura ante los reintentos de Meta,
 * en vez de un "consulta y luego inserta" que dos webhooks simultáneos
 * ganarían los dos.
 */
export const adAttribution = pgTable(
  "ad_attribution",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    /**
     * El identificador del clic en el anuncio. Es la llave de TODO: sin él no
     * hay nada que reportarle a Meta. Nullable porque hay referrals sin clid,
     * y porque sin la bandera ATRIBUCION no se guarda (018): el origen del
     * anuncio se ve siempre, el identificador de clic solo si se atribuye.
     */
    ctwaClid: text("ctwa_clid"),
    sourceId: text("source_id"),
    sourceType: text("source_type"),
    sourceUrl: text("source_url"),
    headline: text("headline"),
    body: text("body"),
    mediaType: text("media_type"),
    /**
     * 018 — La imagen del creativo, copiada del CDN de Meta (su URL caduca en
     * días). Compartida por todas las conversaciones del mismo `source_id`: se
     * descarga una vez por anuncio. Borrar el adjunto deja la fila sin imagen,
     * no apuntando a nada.
     */
    imageAssetId: text("image_asset_id").references(() => mediaAsset.id, {
      onDelete: "set null",
    }),
    /**
     * El referral recortado a sus claves conocidas (018: con cotas de tamaño,
     * y sin `ctwa_clid` si la bandera estaba apagada). Es la póliza contra
     * "Meta agregó un campo", y de aquí se vuelve a leer la URL de la imagen
     * cuando hay que reparar la copia.
     */
    raw: jsonb("raw").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ad_attribution_org_conversation_uq").on(
      t.organizationId,
      t.conversationId
    ),
    index("ad_attribution_org_contact_idx").on(t.organizationId, t.contactId),
    // 018 — la imagen ya guardada de un anuncio, y a qué filas asignarla.
    index("ad_attribution_org_source_idx").on(t.organizationId, t.sourceId),
  ]
);

/**
 * Enrutamiento por anuncio: vincula el `source_id` de un anuncio de Meta con el servicio u oferta que
 * el agente debe perseguir cuando una conversación llega de él, más reglas propias del negocio.
 *
 * Una fila por (organización, anuncio). `service_id` / `combo_id` son excluyentes (a lo sumo uno) y se
 * ponen en NULL si el servicio u oferta se borra: el flujo degrada al comportamiento genérico del
 * anuncio en vez de fallar. `exclusive` (por defecto sí) hace que el agente no ofrezca otros servicios
 * por iniciativa propia. Que `exclusive` exija un destino lo valida Zod (`lib/ad-flow.ts`), no la base,
 * justamente para que borrar el servicio no choque con un CHECK.
 */
export const adFlow = pgTable(
  "ad_flow",
  {
    id: text("id").primaryKey(), // prefix: 'adf'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** El `source_id` del referral de Meta (el id del anuncio). */
    sourceId: text("source_id").notNull(),
    /** Etiqueta para reconocerlo en la lista (opcional: la lista también muestra el titular detectado). */
    headline: text("headline"),
    serviceId: text("service_id").references(() => service.id, { onDelete: "set null" }),
    comboId: text("combo_id").references(() => combo.id, { onDelete: "set null" }),
    /** Reglas libres del negocio para este anuncio (hasta 1500 caracteres). */
    promptRules: text("prompt_rules"),
    active: boolean("active").notNull().default(true),
    exclusive: boolean("exclusive").notNull().default(true),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ad_flow_org_source_uq").on(t.organizationId, t.sourceId),
    check("ad_flow_one_target", sql`${t.serviceId} is null or ${t.comboId} is null`),
  ]
);

/**
 * Segmentos (Paso 2) — Registro estructurado del servicio u oferta por el que un contacto MOSTRÓ INTERÉS, sin exigir
 * que lo haya agendado ni comprado. Una fila por (contacto, destino, fuente): volver a ver el mismo interés solo
 * mueve `last_seen_at` (upsert idempotente).
 *
 * `service_id` / `combo_id` son excluyentes y uno de los dos es obligatorio (CHECK). Se borran en cascada con el
 * servicio u oferta: un interés sin destino no dice nada. Los servicios se archivan (`deleted_at`) en vez de
 * borrarse, así que el historial sigue ahí.
 *
 * `source`: `ad` = vino de un anuncio con flujo de enrutamiento · `agent` = el agente lo identificó en la
 * conversación · `manual` = lo marcó una persona. Solo conversaciones reales: el Laboratorio nunca llega aquí.
 */
export const contactInterest = pgTable(
  "contact_interest",
  {
    id: text("id").primaryKey(), // prefix: 'cin'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    serviceId: text("service_id").references(() => service.id, { onDelete: "cascade" }),
    comboId: text("combo_id").references(() => combo.id, { onDelete: "cascade" }),
    source: text("source", { enum: ["ad", "agent", "manual"] }).notNull(),
    /** Referencia de la fuente: el `source_id` del anuncio, o el id de la conversación del agente. */
    sourceRef: text("source_ref"),
    firstSeenAt: timestamp("first_seen_at").notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "contact_interest_one_target",
      sql`(${t.serviceId} is not null and ${t.comboId} is null) or (${t.serviceId} is null and ${t.comboId} is not null)`
    ),
    // El upsert: un servicio y un combo por separado (los índices parciales evitan el NULL que nunca choca).
    uniqueIndex("contact_interest_service_uq")
      .on(t.organizationId, t.contactId, t.serviceId, t.source)
      .where(sql`${t.serviceId} is not null`),
    uniqueIndex("contact_interest_combo_uq")
      .on(t.organizationId, t.contactId, t.comboId, t.source)
      .where(sql`${t.comboId} is not null`),
    index("contact_interest_org_contact_idx").on(t.organizationId, t.contactId),
  ]
);

/**
 * Segmentos (Paso 3) — Una campaña a un segmento de contactos existentes. NO manda nada por sí misma: lleva una foto de
 * los filtros y de la audiencia, y un barrido (`server/segments/campanas.ts`) la avanza por lotes arrancando un flujo
 * MANUAL con `enqueueFirstStep` (el motor aplica baja, ventana de 24 h, plantilla aprobada, tope por contacto y monedas).
 *
 * `status`: borrador → programada | en_curso → pausada ⇄ en_curso → completada | cancelada.
 * `purpose`: `seguimiento` (utilidad: reactivar a quien ya tiene relación con el negocio) o `promocion` (marketing:
 * exige el permiso de WhatsApp del contacto, `whatsapp_consent_at`). `require_consent` lo exige también en un
 * seguimiento si el negocio así lo quiere.
 * El flujo (`flow_id`) queda en NULL si se borra: la campaña no puede lanzarse hasta elegir otro.
 */
export const segmentCampaign = pgTable(
  "segment_campaign",
  {
    id: text("id").primaryKey(), // prefix: 'scp'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: text("status", { enum: ["borrador", "programada", "en_curso", "pausada", "cancelada", "completada"] })
      .notNull()
      .default("borrador"),
    purpose: text("purpose", { enum: ["seguimiento", "promocion"] }).notNull().default("seguimiento"),
    requireConsent: boolean("require_consent").notNull().default(false),
    flowId: text("flow_id").references(() => automationFlow.id, { onDelete: "set null" }),
    /** Los filtros del segmento tal como se vieron (foto: no cambia aunque cambien los datos). */
    filters: jsonb("filters").notNull(),
    /** Resumen de la audiencia al crearla (coinciden, listos, excluidos por motivo, truncado). */
    audience: jsonb("audience").notNull(),
    /** Ritmo: cuántos contactos por lote y cada cuántos segundos sale un lote. */
    batchSize: integer("batch_size").notNull().default(10),
    intervalSeconds: integer("interval_seconds").notNull().default(300),
    /** Tope de destinatarios que se escriben en esta campaña (el resto queda omitido por el tope). */
    maxRecipients: integer("max_recipients").notNull().default(500),
    /** Días sin escribirle a quien ya recibió otra campaña (0 = sin enfriamiento). */
    cooldownDays: integer("cooldown_days").notNull().default(7),
    scheduledFor: timestamp("scheduled_for"),
    /** Cuándo toca el próximo lote; el barrido lo reclama con un UPDATE condicional (una sola instancia por lote). */
    nextBatchAt: timestamp("next_batch_at"),
    launchedAt: timestamp("launched_at"),
    pausedAt: timestamp("paused_at"),
    /** Por qué se pausó sola (muchos fallos, flujo apagado…); NULL si la pausó una persona. */
    pauseReason: text("pause_reason"),
    finishedAt: timestamp("finished_at"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("segment_campaign_org_idx").on(t.organizationId, t.createdAt),
    index("segment_campaign_due_idx").on(t.status, t.nextBatchAt),
  ]
);

/**
 * Un destinatario de la campaña, también los EXCLUIDOS (con su motivo): la campaña recuerda a quién NO se le escribió y
 * por qué. `pendiente` → `encolado` (se reclama ANTES de encolar y se suelta si falla) → `enviado` | `fallido` |
 * `omitido`; `convertido` = agendó o compró después del envío.
 */
export const segmentCampaignRecipient = pgTable(
  "segment_campaign_recipient",
  {
    id: text("id").primaryKey(), // prefix: 'scr'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => segmentCampaign.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["pendiente", "encolado", "enviado", "omitido", "fallido", "convertido"] })
      .notNull()
      .default("pendiente"),
    /** Código del motivo de omisión o del fallo (`opted_out`, `no_consent`, `rate_limit`…). */
    reason: text("reason"),
    /** Texto técnico del fallo (corto), para quien lo revise. */
    detail: text("detail"),
    via: text("via"),
    position: integer("position").notNull().default(0),
    /** Intentos de encolar que fallaron (tras 3 queda `fallido`). */
    attempts: integer("attempts").notNull().default(0),
    queuedAt: timestamp("queued_at"),
    resolvedAt: timestamp("resolved_at"),
    convertedAt: timestamp("converted_at"),
    /** Lo que tocó en la plantilla con botones: `si` («Sí, agendar») o `no` («No por ahora»). NULL = no respondió. */
    response: text("response", { enum: ["si", "no"] }),
    respondedAt: timestamp("responded_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("segment_campaign_recipient_uq").on(t.campaignId, t.contactId),
    index("segment_campaign_recipient_status_idx").on(t.campaignId, t.status, t.position),
    index("segment_campaign_recipient_org_contact_idx").on(t.organizationId, t.contactId),
  ]
);

/**
 * Cada intento de reportarle un desenlace a Meta. Las filas `skipped` no son
 * basura: son la respuesta a "¿por qué este lead no aparece en Meta?", que sin
 * ellas se contesta adivinando.
 */
export const conversionEvent = pgTable(
  "conversion_event",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    attributionId: text("attribution_id").references(() => adAttribution.id, {
      onDelete: "set null",
    }),
    /** Nombre del catálogo de Meta tal cual (`QualifiedLead`, `Purchase`). */
    eventName: text("event_name").notNull(),
    status: text("status", { enum: ["pending", "sent", "failed", "skipped"] })
      .notNull()
      .default("pending"),
    /** Motivo legible: por qué se omitió, o qué contestó Meta. */
    error: text("error"),
    /**
     * Acuse del envío. Es la única referencia que Meta pide para rastrear un
     * evento de su lado; sin persistirla, un `sent` no se puede reclamar.
     */
    fbTraceId: text("fb_trace_id"),
    sentAt: timestamp("sent_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    // El dedup ES este índice: la fila se inserta ANTES de hablar con Meta y
    // con ON CONFLICT DO NOTHING. Dos movimientos simultáneos del mismo lead
    // no pueden mandar dos compras.
    uniqueIndex("conversion_event_org_conv_name_uq").on(
      t.organizationId,
      t.conversationId,
      t.eventName
    ),
    index("conversion_event_org_created_idx").on(
      t.organizationId,
      t.createdAt
    ),
  ]
);

/** Automatización. */

export const automationFlow = pgTable(
  "automation_flow",
  {
    id: text("id").primaryKey(), // prefix: 'aut'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(), // ej: "Flujo de Cumpleaños"
    triggerType: text("trigger_type", {
      enum: [
        "birthday",
        "booking_reminder",
        "tag_added",
        "manual",
        // El lead pasa a una etapa del embudo (`trigger_config.toStageId` la acota) / nace un lead nuevo.
        "stage_changed",
        "lead_created",
        // La cita: se creó (o se movió) / se confirmó / el cliente no llegó.
        "booking_created",
        "booking_confirmed",
        "booking_no_show",
        // La cita se cerró como realizada / una venta se cobró en Caja.
        "booking_completed",
        "sale_completed",
        // Una conversación registra su anuncio de origen (Click-to-WhatsApp; `trigger_config.sourceId` lo acota).
        "ad_referral",
        // Un cliente desbloquea un premio de la tarjeta de fidelidad (`trigger_config.stamps` acota el hito).
        "loyalty_reward_unlocked",
        // Cada sello que se suma a la tarjeta (`trigger_config.stamps` exacto / `minStamps` mínimo).
        "loyalty_stamp_earned",
        // Un cliente canjea un premio de su tarjeta (`trigger_config.stamps` acota el hito). Se avisa tras el commit del canje.
        "loyalty_reward_redeemed",
        // Un premio con vigencia está por vencer (`trigger_config.daysBefore`, `stamps`). Lo dispara un barrido, no un hecho.
        "loyalty_reward_expiring",
      ],
    }).notNull(),
    /**
     * Ajustes del disparador (JSON): `{ "toStageId": "stg_…" }` para `stage_changed` (sin él, cualquier
     * cambio de etapa) y `{ "hour": 10 }` para `birthday` (hora local del negocio; 10 por defecto).
     */
    triggerConfig: jsonb("trigger_config"),
    active: boolean("active").notNull().default(true),
    /**
     * Cómo se edita el flujo. `simple`: lista lineal; las aristas se derivan de ella y la posición `y` de los pasos
     * ES el orden de ejecución. `canvas`: grafo dibujado; las aristas son las que el usuario trazó y las posiciones
     * son solo visuales (el motor entra por `entry_step_id` y sigue las aristas).
     */
    editorMode: text("editor_mode", { enum: ["simple", "canvas"] }).notNull().default("simple"),
    /** La cámara del lienzo y la posición del nodo disparador: `{ x, y, zoom, trigger: { x, y } }`. */
    viewport: jsonb("viewport"),
    /** El paso por el que arranca el flujo en modo `canvas` (la salida del nodo disparador). NULL = no arranca nada. */
    entryStepId: text("entry_step_id").references((): AnyPgColumn => automationStep.id, { onDelete: "set null" }),
    /**
     * SIN USO (migración 0108): la opción «También a clientes sin chat» se quitó; el saludo de cumpleaños es siempre para
     * todos, con o sin chat. La columna queda para no borrar datos con otra migración.
     */
    reachWithoutChatSince: timestamp("reach_without_chat_since"),
    /**
     * (0117) El agente espera a que este flujo termine: mientras una ejecución suya con el contacto esté `running` o
     * `waiting` (hasta `RETENCION_MAX_MS`), el agente incluido no contesta a ese contacto. Apagado por defecto.
     */
    holdAgent: boolean("hold_agent").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("automation_flow_org_idx").on(t.organizationId, t.active)]
);

export const automationStep = pgTable(
  "automation_step",
  {
    id: text("id").primaryKey(), // prefix: 'stp'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    flowId: text("flow_id")
      .notNull()
      .references(() => automationFlow.id, { onDelete: "cascade" }),
    stepType: text("step_type", {
      // `wait_until`: espera hasta una hora anclada a la cita (p. ej. «un día antes»).
      // `add_tag`/`remove_tag`/`set_stage`: acciones sobre el CRM; `condition`: decide si el flujo sigue.
      // `wait_reply`: pausa la ejecución hasta que el cliente responda (o venza el tiempo límite).
      enum: [
        "delay",
        "send_whatsapp",
        "send_media",
        "condition",
        "add_tag",
        "remove_tag",
        "set_stage",
        "wait_until",
        "wait_reply",
        // Paso 3: memoria entre nodos, enrutamiento multi-rama (solo lienzo) y código aislado (tras una bandera de plataforma).
        "set_var",
        "switch",
        "code_js",
        // Paso 5: pasa la conversación a una persona (apaga la IA y avisa en la bandeja).
        "human_handoff",
        // Cierra una rama a propósito (solo lienzo).
        "end_flow",
      ],
    }).notNull(),
    /** 
     * Configuración interna del nodo (JSON):
     * Ej para delay: { "amount": 1, "unit": "days", "sendAtHour": 10 }
     * Ej para mensaje: { "templateId": "...", "content": "Hola {{name}}..." }
     */
    config: jsonb("config").notNull(),
    positionX: integer("position_x").notNull().default(0),
    positionY: integer("position_y").notNull().default(0),
  },
  (t) => [index("automation_step_flow_idx").on(t.flowId)]
);

/**
 * Aristas del grafo de un flujo: de qué paso sale, a cuál llega y por qué «asa». Son la fuente de verdad del
 * orden de ejecución. Hasta el lienzo visual, el Modo Simple las deriva de la lista de pasos
 * (`compileLinearEdges`). Una arista por asa: único `(source_step_id, source_handle)`.
 */
export const automationEdge = pgTable(
  "automation_edge",
  {
    id: text("id").primaryKey(), // prefix: 'edg'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    flowId: text("flow_id")
      .notNull()
      .references(() => automationFlow.id, { onDelete: "cascade" }),
    sourceStepId: text("source_step_id")
      .notNull()
      .references(() => automationStep.id, { onDelete: "cascade" }),
    targetStepId: text("target_step_id")
      .notNull()
      .references(() => automationStep.id, { onDelete: "cascade" }),
    // Texto libre en SQL (sin CHECK). Las asas estáticas (`default`, `true`, `false`, `late`, `timeout`, `confirmed`,
    // `declined`, `reschedule`, `other`) y las de un `switch` (`case_<id>`) las valida `isEdgeHandle` en la capa de código.
    sourceHandle: text("source_handle").notNull().default("default"),
  },
  (t) => [
    uniqueIndex("automation_edge_source_handle_uq").on(t.sourceStepId, t.sourceHandle),
    index("automation_edge_flow_idx").on(t.flowId),
  ]
);

/**
 * Una ejecución de un flujo para un contacto. Único por `(org, flujo, contacto, llave)`: dos disparos del mismo
 * evento crean un solo `run`. Cada tarea de la cola apunta a su `run`.
 */
export const automationRun = pgTable(
  "automation_run",
  {
    id: text("id").primaryKey(), // prefix: 'arn'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    flowId: text("flow_id")
      .notNull()
      .references(() => automationFlow.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["running", "waiting", "completed", "failed", "cancelled"] })
      .notNull()
      .default("running"),
    /** El paso en el que está (o estuvo por última vez). NULL si el paso se borró. */
    currentStepId: text("current_step_id").references(() => automationStep.id, { onDelete: "set null" }),
    /** Datos estables del arranque (`{ "bookingId": "bk_…" }` en los flujos de cita). */
    context: jsonb("context").notNull().default(sql`'{}'::jsonb`),
    /** Qué espera mientras `waiting`: un instante (`time`) o la respuesta del cliente (`reply`, Fase 4). */
    waitingFor: text("waiting_for", { enum: ["reply", "time"] }),
    /** Hasta cuándo espera la respuesta (el límite de `wait_reply`); NULL si no espera una respuesta. */
    waitingUntil: timestamp("waiting_until"),
    dedupeKey: text("dedupe_key").notNull(),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    endedAt: timestamp("ended_at"),
  },
  (t) => [
    uniqueIndex("automation_run_dedupe_uq").on(t.organizationId, t.flowId, t.contactId, t.dedupeKey),
    index("automation_run_flow_status_idx").on(t.flowId, t.status),
    index("automation_run_org_contact_idx").on(t.organizationId, t.contactId),
  ]
);

export const automationQueue = pgTable(
  "automation_queue",
  {
    id: text("id").primaryKey(), // prefix: 'que'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    flowId: text("flow_id")
      .notNull()
      .references(() => automationFlow.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    stepId: text("step_id")
      .notNull()
      .references(() => automationStep.id, { onDelete: "cascade" }),
    status: text("status", {
      enum: ["pending", "processing", "completed", "cancelled", "failed"],
    })
      .notNull()
      .default("pending"),
    scheduledFor: timestamp("scheduled_for").notNull(), // Cuándo debe ejecutarse
    /** Cuándo un worker la tomó (`processing`). Una toma vieja se considera caída y se reclama. */
    lockedAt: timestamp("locked_at"),
    /** Intentos ya iniciados: se suma al tomar la fila, así un fallo que mata al worker también cuenta. */
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    error: text("error"),
    /**
     * Llave de idempotencia de un disparador: «birthday:2026», «stage:<lead>:<etapa>», «lead_created:<lead>».
     * Con el índice único, encolar dos veces lo mismo para el mismo contacto y flujo no inserta la segunda.
     * Los pasos siguientes de un flujo no la llevan (NULL: no choca).
     */
    dedupeKey: text("dedupe_key"),
    /**
     * La cita de la que nació la tarea (disparadores de cita). Es el contexto del paso: de ella salen la hora
     * a la que se ancla `wait_until` y las variables `{{fecha}}`/`{{hora}}`, y con ella se revalida que siga
     * vigente. Se copia al paso siguiente; al borrarse la cita se va la cola pendiente.
     */
    bookingId: text("booking_id").references(() => booking.id, { onDelete: "cascade" }),
    /** La ejecución a la que pertenece la tarea. NULL: tareas anteriores a los `run` (terminan igual, sin crear uno). */
    runId: text("run_id").references(() => automationRun.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("automation_queue_booking_idx").on(t.bookingId),
    index("automation_queue_run_idx").on(t.runId),
    uniqueIndex("automation_queue_dedupe_uq").on(t.organizationId, t.flowId, t.contactId, t.dedupeKey),
    index("automation_queue_status_scheduled_idx").on(t.status, t.scheduledFor),
    index("automation_queue_org_contact_idx").on(t.organizationId, t.contactId),
  ]
);

export const automationExecutionLog = pgTable(
  "automation_execution_log",
  {
    id: text("id").primaryKey(), // prefix: 'log'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    flowId: text("flow_id")
      .notNull()
      .references(() => automationFlow.id, { onDelete: "cascade" }),
    // Opcional: si el paso se elimina, el historial de ejecuciones se conserva con step_id en NULL.
    stepId: text("step_id").references(() => automationStep.id, { onDelete: "set null" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contact.id, { onDelete: "cascade" }),
    /** La tarea de la cola que lo produjo: llave de idempotencia (un solo éxito por tarea). */
    queueId: text("queue_id").references(() => automationQueue.id, { onDelete: "set null" }),
    /** `skipped`: el disparador evaluó al cliente y NO arrancó el flujo (el motivo va en `metadata.reason`). */
    status: text("status", {
      enum: ["success", "failed", "skipped_rate_limit", "skipped_opt_out", "skipped"],
    }).notNull(),
    metadata: jsonb("metadata"), // Payload enviado, response de Meta API, variables inyectadas
    /** Solo en `skipped`: la llave del disparo omitido («birthday:2026»). Un cliente se omite una vez por disparo. */
    skipKey: text("skip_key"),
    executedAt: timestamp("executed_at").notNull().defaultNow(),
  },
  (t) => [
    index("automation_log_org_contact_idx").on(t.organizationId, t.contactId),
    index("automation_log_flow_step_idx").on(t.flowId, t.stepId),
    index("automation_log_executed_at_idx").on(t.executedAt),
    // Idempotencia: una tarea no puede registrar dos éxitos (un reintento tras caerse el worker no duplica).
    uniqueIndex("automation_log_queue_success_uq")
      .on(t.queueId)
      .where(sql`${t.status} = 'success'`),
    // Idempotencia de las omisiones: el barrido corre cada 30 min y no repite la misma línea.
    uniqueIndex("automation_log_skip_uq")
      .on(t.organizationId, t.flowId, t.contactId, t.skipKey)
      .where(sql`${t.status} = 'skipped'`),
  ]
);

/**
 * Relaciones de las automatizaciones (solo para consultas relacionales de Drizzle: no cambian el
 * esquema ni generan migración). Cada `many` tiene su `one` del otro lado.
 */
export const automationFlowRelations = relations(automationFlow, ({ many }) => ({
  steps: many(automationStep),
  queue: many(automationQueue),
  logs: many(automationExecutionLog),
}));

export const automationStepRelations = relations(automationStep, ({ one, many }) => ({
  flow: one(automationFlow, { fields: [automationStep.flowId], references: [automationFlow.id] }),
  queue: many(automationQueue),
  logs: many(automationExecutionLog),
}));

export const automationQueueRelations = relations(automationQueue, ({ one }) => ({
  flow: one(automationFlow, { fields: [automationQueue.flowId], references: [automationFlow.id] }),
  step: one(automationStep, { fields: [automationQueue.stepId], references: [automationStep.id] }),
  contact: one(contact, { fields: [automationQueue.contactId], references: [contact.id] }),
}));

export const automationExecutionLogRelations = relations(automationExecutionLog, ({ one }) => ({
  flow: one(automationFlow, {
    fields: [automationExecutionLog.flowId],
    references: [automationFlow.id],
  }),
  step: one(automationStep, {
    fields: [automationExecutionLog.stepId],
    references: [automationStep.id],
  }),
  contact: one(contact, { fields: [automationExecutionLog.contactId], references: [contact.id] }),
}));

/** Las automatizaciones que tocaron a un contacto (cola pendiente e historial de ejecución). */
export const contactAutomationRelations = relations(contact, ({ many }) => ({
  automationQueue: many(automationQueue),
  automationLogs: many(automationExecutionLog),
}));

/** Conexión del negocio con su dataset de Meta (token cifrado en reposo). */
export const capiSettings = pgTable(
  "capi_settings",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    datasetId: text("dataset_id").notNull(),
    tokenCipher: text("token_cipher").notNull(),
    tokenIv: text("token_iv").notNull(),
    tokenTag: text("token_tag").notNull(),
    /**
     * Qué etapa significa "lead calificado" PARA ESTE NEGOCIO. Las etapas
     * sembradas de Vocero no incluyen ninguna con ese nombre y cada quien
     * renombra las suyas, así que se elige en vez de adivinarse. NULL = ese
     * evento no se emite. `set null` a propósito: borrar la etapa apaga el
     * evento, no rompe la configuración.
     */
    qualifiedStageId: text("qualified_stage_id").references(
      () => pipelineStage.id,
      { onDelete: "set null" }
    ),
    status: text("status", { enum: ["connected", "error"] })
      .notNull()
      .default("connected"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("capi_settings_org_uq").on(t.organizationId)]
);

/* ============================================================
 * 038 — Conector de la Marketing API de Meta (detrás de ATRIBUCION)
 * ============================================================ */

/** Credenciales de la cuenta publicitaria del negocio (token cifrado en reposo). */
export const metaAdsSettings = pgTable(
  "meta_ads_settings",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Siempre `act_<dígitos>`. */
    adAccountId: text("ad_account_id").notNull(),
    tokenCipher: text("token_cipher").notNull(),
    tokenIv: text("token_iv").notNull(),
    tokenTag: text("token_tag").notNull(),
    status: text("status", { enum: ["connected", "error"] })
      .notNull()
      .default("connected"),
    /** Último problema legible (sin secretos). */
    lastError: text("last_error"),
    accountName: text("account_name"),
    currency: text("currency"),
    /** Hasta cuándo no se llama a Meta (límite de uso). */
    pausedUntil: timestamp("paused_until"),
    /** Golpes de límite seguidos: alimenta el backoff. */
    rateHits: integer("rate_hits").notNull().default(0),
    lastSpendSyncAt: timestamp("last_spend_sync_at"),
    /** 039 — Último listado completo de la cuenta. */
    catalogSyncedAt: timestamp("catalog_synced_at"),
    /** 039 — El día más antiguo cuyo gasto ya se trajo. */
    spendCoveredSince: date("spend_covered_since", { mode: "string" }),
    /** 039 — Hasta qué día atrás pide Resultados que se rellene (lo borra el worker al llegar). */
    spendBackfillFrom: date("spend_backfill_from", { mode: "string" }),
    /** 039 — Zona horaria de la cuenta: Meta corta los días en ella. */
    accountTimezone: text("account_timezone"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("meta_ads_settings_org_uq").on(t.organizationId)]
);

/**
 * Catálogo de anuncios de Meta y, a la vez, su cola de sincronización: una fila
 * `pending` vencida es una tarea. Sin FK a `ad_attribution`: el `source_id` es
 * texto de Meta y el anuncio puede existir sin conversación.
 */
export const metaAd = pgTable(
  "meta_ad",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    adId: text("ad_id").notNull(),
    adName: text("ad_name"),
    adsetId: text("adset_id"),
    adsetName: text("adset_name"),
    campaignId: text("campaign_id"),
    campaignName: text("campaign_name"),
    status: text("status", {
      enum: ["pending", "synced", "not_found", "failed"],
    })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at").notNull().defaultNow(),
    lockedAt: timestamp("locked_at"),
    lastError: text("last_error"),
    syncedAt: timestamp("synced_at"),
    spendSyncedAt: timestamp("spend_synced_at"),
    /** 039 — `effective_status` de Meta (ACTIVE, PAUSED, CAMPAIGN_PAUSED, ADSET_PAUSED…). */
    effectiveStatus: text("effective_status"),
    /** 039 — La última vez que el listado de la cuenta devolvió este anuncio. */
    listedAt: timestamp("listed_at"),
    /* 040 — El creativo del anuncio (de `/ads?fields=creative{…}`). */
    creativeId: text("creative_id"),
    creativeTitle: text("creative_title"),
    creativeBody: text("creative_body"),
    /** URLs tal como las dio Meta: caducan, solo sirven para descargar la copia local. */
    creativeThumbUrl: text("creative_thumb_url"),
    creativeImageUrl: text("creative_image_url"),
    /** La URL de la que salió la copia actual (para saber si el creativo cambió). */
    creativeSourceUrl: text("creative_source_url"),
    /** `media_asset.id` de la copia local; sin FK: se limpia a mano al reemplazarla. */
    creativeAssetId: text("creative_asset_id"),
    /** `preview_shareable_link` ya validado (https de un host de Meta). */
    previewLink: text("preview_link"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("meta_ad_org_ad_uq").on(t.organizationId, t.adId),
    index("meta_ad_org_status_due_idx").on(t.organizationId, t.status, t.nextAttemptAt),
    index("meta_ad_org_campaign_idx").on(t.organizationId, t.campaignId),
    // 047 — Listar y contar los anuncios de un conjunto, y resolver un disparador por conjunto.
    index("meta_ad_org_adset_idx").on(t.organizationId, t.adsetId),
  ]
);

/** Gasto de un anuncio en un día (la fecha de la cuenta publicitaria). */
export const metaAdSpend = pgTable(
  "meta_ad_spend",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    adId: text("ad_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    spend: numeric("spend", { precision: 14, scale: 2 }).notNull(),
    currency: text("currency").notNull(),
    syncedAt: timestamp("synced_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("meta_ad_spend_org_ad_day_uq").on(t.organizationId, t.adId, t.day),
    index("meta_ad_spend_org_day_idx").on(t.organizationId, t.day),
  ]
);

/** 039 — Gasto diario de la CUENTA publicitaria, para cuadrar con lo desglosado por anuncio. */
export const metaAccountSpend = pgTable(
  "meta_account_spend",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    spend: numeric("spend", { precision: 14, scale: 2 }).notNull(),
    currency: text("currency").notNull(),
    syncedAt: timestamp("synced_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("meta_account_spend_org_day_uq").on(t.organizationId, t.day)]
);

/* ============================================================
 * Proveedor de IA (Ajustes → IA)
 * ============================================================ */

/**
 * Credencial del proveedor de IA de la organización (puerto de `ai_credentials`
 * de Vocero Cloud, issue #85). Una fila por organización: proveedor (su
 * `base_url` OpenAI-compatible), modelo y token cifrado con los mismos helpers
 * que el de WhatsApp; hacia fuera solo `token_last4`.
 *
 * `status` lo escribe el adaptador según lo que respondió QUIEN COBRA: 401 →
 * `paused_invalid_token`, 402 → `paused_no_credit`. Un 429 o un 500 no pausan
 * (ver `server/ai/credentials.ts`). Guardar un token nuevo vuelve a `active`.
 *
 * Sin fila, el adaptador cae a las variables `OPENROUTER_*` del entorno
 * (respaldo para instalaciones automatizadas); con fila, la fila manda.
 */
export const aiCredentials = pgTable(
  "ai_credentials",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Preset de la UI; `base_url` es lo que de verdad identifica al proveedor. */
    provider: text("provider", { enum: ["openrouter", "openai_compatible"] })
      .notNull()
      .default("openrouter"),
    baseUrl: text("base_url").notNull(),
    model: text("model").notNull(),
    tokenCipher: text("token_cipher").notNull(),
    tokenIv: text("token_iv").notNull(),
    tokenTag: text("token_tag").notNull(),
    /** Lo ÚNICO del token que puede salir hacia el cliente. */
    tokenLast4: text("token_last4").notNull(),
    status: text("status", {
      enum: ["active", "paused_invalid_token", "paused_no_credit"],
    })
      .notNull()
      .default("active"),
    statusReason: text("status_reason"),
    statusChangedAt: timestamp("status_changed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("ai_credentials_org_uq").on(t.organizationId)]
);

/* ============================================================
 * 021 — Despacho al cerebro
 * ============================================================ */

/**
 * El outbox del despachador (spec 021): los turnos que el CRM le empuja a un
 * cerebro externo. El mensaje ya está en `message` antes de que exista una
 * fila aquí: bandeja primero, cerebro después.
 *
 * Misma tabla, columnas y estados que `dispatch` de Vocero Cloud, sin lo que
 * allá es de la plataforma (`brain_generation`, `expires_at`, `brain_kind`,
 * `responded_message_id`).
 */
export const dispatch = pgTable(
  "dispatch",
  {
    /** Es el `dispatchId` que viaja al cerebro: la clave de idempotencia. */
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    status: text("status", {
      enum: [
        "pendiente",
        "en_vuelo",
        "entregado",
        "caducado_a_humano",
        "descartado",
      ],
    })
      .notNull()
      .default("pendiente"),
    /** Sube al tomar la fila: distingue a dos dueños de un mismo lease. */
    attempts: integer("attempts").notNull().default(0),
    /**
     * La ventana de agrupado: cada mensaje nuevo de la conversación la empuja
     * hacia adelante. El worker solo toma filas cuyo `not_before` ya venció,
     * así que una ráfaga se junta sola.
     */
    notBefore: timestamp("not_before").notNull().defaultNow(),
    firstMessageAt: timestamp("first_message_at").notNull(),
    lastMessageAt: timestamp("last_message_at").notNull(),
    leasedUntil: timestamp("leased_until"),
    /**
     * 025 — Los entrantes que este despacho le DEBE al cerebro: los que lo
     * encolaron o lo extendieron.
     *
     * La ráfaga se delimita por el último saliente, y eso confunde «sin
     * responder» con «sin entregar»: lo que el cliente escribe mientras el
     * cerebro piensa queda DETRÁS de su respuesta. Con los ids anotados, ese
     * mensaje viaja aunque ya haya una respuesta después de él. Nulo en filas
     * anteriores a esta columna, que se comportan como antes.
     */
    messageIds: jsonb("message_ids").$type<string[]>(),
    /** Motivo del último fallo. Nunca el cuerpo firmado ni la llave. */
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    /**
     * La pieza central de esta tabla: como máximo UN despacho vivo por
     * conversación. De aquí salen el agrupado de ráfagas y el orden, y
     * sobreviven a que alguien reescriba el worker, porque la garantía la da
     * Postgres y no la lógica.
     */
    uniqueIndex("dispatch_conversation_vivo_uq")
      .on(t.conversationId)
      .where(sql`${t.status} in ('pendiente', 'en_vuelo')`),
    /**
     * La tarjeta «Quién responde» pregunta por el último entregado y el último
     * fallido. Con `updated_at` en el índice esa pregunta cuesta lo mismo con
     * cien filas que con un millón; sin él, cada refresco ordenaba todo el
     * histórico. (En Vocero Cloud es `dispatch_org_status_idx`, sin la tercera
     * columna: este es su superconjunto.)
     */
    index("dispatch_org_status_updated_idx").on(
      t.organizationId,
      t.status,
      t.updatedAt
    ),
    // La consulta del worker: pendientes cuya ventana ya venció.
    index("dispatch_status_notbefore_idx").on(t.status, t.notBefore),
  ]
);

/**
 * Notificaciones del equipo (la campanita y `/notificaciones`): una fila por cosa
 * que pasó en el negocio — una cita agendada o cancelada, una venta, un contacto
 * nuevo por WhatsApp. Son de la ORGANIZACIÓN (todas las personas del equipo ven las
 * mismas), siempre se leen y se marcan filtrando por `organization_id`. `link` es
 * la ruta interna a la que lleva (la cita, la venta).
 */
export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(), // prefix: 'ntf'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    message: text("message").notNull(),
    category: text("category", { enum: ["cita", "venta", "whatsapp", "sistema"] }).notNull(),
    isRead: boolean("is_read").notNull().default(false),
    link: text("link"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("notifications_org_created_idx").on(t.organizationId, t.createdAt),
    index("notifications_org_unread_idx").on(t.organizationId, t.isRead),
  ]
);


/**
 * 046 — Cada intento de contratar un plan con la pasarela. Su id es el `external_reference` (opaco): organización
 * y plan se leen de AQUÍ, nunca del texto que viaja por Mercado Pago. Las tablas `billing_*` las escribe solo
 * `src/server/billing/` (una prueba de vigilancia lo comprueba).
 */
export const billingCheckout = pgTable(
  "billing_checkout",
  {
    id: text("id").primaryKey(), // prefix: 'bck'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    planId: text("plan_id")
      .notNull()
      .references(() => plan.id),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    status: text("status", { enum: ["pending", "authorized", "paid", "failed", "abandoned", "replaced"] })
      .notNull()
      .default("pending"),
    mpPreapprovalId: text("mp_preapproval_id"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    payerEmail: text("payer_email"),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    completedAt: timestamp("completed_at"),
  },
  (t) => [
    index("bck_org_created_idx").on(t.organizationId, t.createdAt),
    uniqueIndex("bck_mp_preapproval_uq").on(t.mpPreapprovalId).where(sql`${t.mpPreapprovalId} is not null`),
  ]
);

/**
 * 046 — Un cobro de la pasarela. `mp_authorized_payment_id` UNIQUE es la clave de idempotencia; el estado solo
 * avanza (pending → rejected → approved → refunded|charged_back). `applied_at` marca que la puerta ya lo aplicó.
 */
export const billingPayment = pgTable(
  "billing_payment",
  {
    id: text("id").primaryKey(), // prefix: 'bpy'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    planId: text("plan_id"),
    planName: text("plan_name"),
    mpPreapprovalId: text("mp_preapproval_id").notNull(),
    mpAuthorizedPaymentId: text("mp_authorized_payment_id").notNull(),
    mpPaymentId: text("mp_payment_id"),
    status: text("status", { enum: ["pending", "rejected", "approved", "refunded", "charged_back", "cancelled"] }).notNull(),
    statusDetail: text("status_detail"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    retryAttempt: integer("retry_attempt").notNull().default(0),
    debitDate: timestamp("debit_date"),
    paidAt: timestamp("paid_at"),
    appliedAt: timestamp("applied_at"),
    needsReview: boolean("needs_review").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bpy_authorized_payment_uq").on(t.mpAuthorizedPaymentId),
    index("bpy_org_created_idx").on(t.organizationId, t.createdAt),
  ]
);

/** 046 — La bandeja de entrada de los webhooks de la pasarela: idempotencia por `x-request-id` y reproceso. */
export const billingWebhookEvent = pgTable(
  "billing_webhook_event",
  {
    id: text("id").primaryKey(), // prefix: 'bwh'
    requestId: text("request_id").notNull(),
    topic: text("topic").notNull(),
    resourceId: text("resource_id").notNull(),
    action: text("action"),
    liveMode: boolean("live_mode"),
    status: text("status", { enum: ["received", "processed", "ignored", "orphan", "failed"] }).notNull().default("received"),
    organizationId: text("organization_id"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    receivedAt: timestamp("received_at").notNull().defaultNow(),
    processedAt: timestamp("processed_at"),
  },
  (t) => [
    uniqueIndex("bwh_request_uq").on(t.requestId),
    index("bwh_status_received_idx").on(t.status, t.receivedAt),
  ]
);

/* ============================================================
 * Monedas (IA y WhatsApp) — detrás de la bandera CREDITS
 *
 * Las tablas se crean SIEMPRE, encendida o apagada la bandera (ADR-001): una tabla vacía es inerte, y a cambio
 * todas las instancias comparten la misma estructura y la misma cadena de migraciones.
 *
 * Las escribe SOLO `src/server/credits/` (una prueba de vigilancia lo comprueba). Cantidades en UNIDADES enteras:
 * 1 moneda = 100 unidades, para cobrar fracciones sin números decimales.
 * ============================================================ */

/**
 * La bolsa de una organización: un saldo de la cuota del plan (vence al cerrar el periodo, no se acumula) y otro de
 * recargas (no vence). Es una CACHÉ del libro: se actualiza en la misma transacción que el movimiento, y
 * `reconcileCredits` comprueba que siga cuadrando. Sin fila = la organización no está medida (nunca se corta).
 */
export const creditAccount = pgTable(
  "credit_account",
  {
    id: text("id").primaryKey(), // prefix: 'cra'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Lo que queda de la cuota del periodo. Nunca baja de 0: lo que falta se toma de las recargas. */
    planBalance: integer("plan_balance").notNull().default(0),
    /** Recargas. Puede quedar en negativo (deuda) hasta que el gasto ya hecho se salde con la siguiente recarga. */
    topupBalance: integer("topup_balance").notNull().default(0),
    /** Plan sin tope (`monthlyCoins = -1`): se mide todo, no se descuenta nada y jamás se corta. */
    unlimited: boolean("unlimited").notNull().default(false),
    /**
     * Modo sombra: con `false` (por defecto) la contabilidad es completa pero NO se corta nada. Se enciende por
     * organización, cuando las tarifas ya se calibraron con datos reales.
     */
    cutEnabled: boolean("cut_enabled").notNull().default(false),
    /** Cuánto puede quedar en negativo antes de cortar: absorbe la carrera entre turnos simultáneos. */
    overdraftLimit: integer("overdraft_limit").notNull().default(0),
    /** El periodo de suscripción cuya cuota está cargada ahora. */
    planPeriodStart: timestamp("plan_period_start"),
    planPeriodEnd: timestamp("plan_period_end"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("credit_account_org_uq").on(t.organizationId),
    check("credit_account_plan_nonneg", sql`${t.planBalance} >= 0`),
    check("credit_account_overdraft_nonneg", sql`${t.overdraftLimit} >= 0`),
  ]
);

/**
 * El libro: inmutable, solo se agregan filas. `idempotency_key` es ÚNICO por organización: repetir una operación
 * (un reintento, un webhook duplicado) no cobra ni abona dos veces. Un gasto que toca los dos saldos deja DOS filas
 * (la segunda con la clave `<clave>~topup`); la primera decide si la operación ya existía.
 */
export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: text("id").primaryKey(), // prefix: 'crl'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["grant", "expire", "spend", "topup", "refund", "adjustment", "reversal"] }).notNull(),
    bucket: text("bucket", { enum: ["plan", "topup"] }).notNull(),
    service: text("service", { enum: ["ai", "whatsapp"] }),
    /** Con signo, en unidades. Nunca 0. */
    amount: integer("amount").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    /** Qué lo originó: `message`, `turn`, `subscription`, `topup`… y su id. Sin FK: el libro sobrevive a lo que referencia. */
    refType: text("ref_type"),
    refId: text("ref_id"),
    periodStart: timestamp("period_start"),
    actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    note: text("note"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("credit_ledger_org_idem_uq").on(t.organizationId, t.idempotencyKey),
    index("credit_ledger_org_created_idx").on(t.organizationId, t.createdAt),
    index("credit_ledger_org_service_idx").on(t.organizationId, t.service, t.createdAt),
    check("credit_ledger_amount_nonzero", sql`${t.amount} <> 0`),
    check(
      "credit_ledger_kind_sign",
      sql`(${t.kind} in ('grant', 'topup') and ${t.amount} > 0) or (${t.kind} in ('expire', 'spend', 'refund') and ${t.amount} < 0) or ${t.kind} in ('adjustment', 'reversal')`
    ),
  ]
);

/**
 * La medición cruda: una fila por llamada a la IA y por envío de WhatsApp, se cobre o no (llave del cliente,
 * Laboratorio, mensajes libres a tarifa 0). Es lo que permite calibrar las tarifas antes de cortar. Independiente
 * del libro: registrar uso nunca mueve el saldo.
 */
export const creditUsage = pgTable(
  "credit_usage",
  {
    id: text("id").primaryKey(), // prefix: 'cru'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    service: text("service", { enum: ["ai", "ai_lab", "ai_analysis", "whatsapp"] }).notNull(),
    /** IA: de quién es la llave — `org` (la del cliente) o `env` (la de la plataforma). */
    source: text("source", { enum: ["org", "env"] }),
    model: text("model"),
    tokensIn: integer("tokens_in"),
    tokensOut: integer("tokens_out"),
    /** Los tokens se estimaron (el proveedor no mandó `usage`). */
    estimated: boolean("estimated").notNull().default(false),
    /** WhatsApp: `text` o la categoría de la plantilla. */
    category: text("category"),
    quantity: integer("quantity").notNull().default(1),
    conversationId: text("conversation_id"),
    refType: text("ref_type"),
    refId: text("ref_id"),
    /** Unidades que se descontaron por esto (0 = solo medido). */
    chargedUnits: integer("charged_units").notNull().default(0),
    /** Con el corte activo, esto habría sido bloqueado (saldo agotado): el dato del modo sombra. */
    wouldCut: boolean("would_cut").notNull().default(false),
    idempotencyKey: text("idempotency_key"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("credit_usage_org_created_idx").on(t.organizationId, t.createdAt),
    index("credit_usage_service_created_idx").on(t.service, t.createdAt),
    uniqueIndex("credit_usage_org_idem_uq")
      .on(t.organizationId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    check("credit_usage_charged_nonneg", sql`${t.chargedUnits} >= 0`),
  ]
);

/**
 * Tarifas versionadas, de la PLATAFORMA (no de una organización). La vigente de una clave es la de `effective_from`
 * más reciente que ya empezó: cambiar un precio es agregar una fila, y cada cobro anota qué tarifa usó.
 */
export const creditRate = pgTable(
  "credit_rate",
  {
    id: text("id").primaryKey(), // prefix: 'crr'
    /** `ai.turn`, `wa.template.marketing`, `wa.template.utility`, `wa.template.authentication`, `wa.text`… */
    key: text("key").notNull(),
    service: text("service", { enum: ["ai", "whatsapp"] }).notNull(),
    category: text("category"),
    unitKind: text("unit_kind", { enum: ["per_turn", "per_1k_tokens", "per_message"] }).notNull(),
    /** Unidades por `unit_kind`. 0 = se mide pero no se cobra (mensajes libres). */
    amount: integer("amount").notNull(),
    effectiveFrom: timestamp("effective_from").notNull().defaultNow(),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("credit_rate_key_from_uq").on(t.key, t.effectiveFrom),
    check("credit_rate_amount_nonneg", sql`${t.amount} >= 0`),
  ]
);

/** Paquetes de recarga que se pueden comprar. De la plataforma. */
export const creditPack = pgTable(
  "credit_pack",
  {
    id: text("id").primaryKey(), // prefix: 'crk'
    name: text("name").notNull(),
    /** Unidades que abona. */
    units: integer("units").notNull(),
    priceCents: integer("price_cents").notNull(),
    currency: text("currency").notNull().default("PEN"),
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("credit_pack_units_pos", sql`${t.units} > 0`),
    check("credit_pack_price_nonneg", sql`${t.priceCents} >= 0`),
  ]
);

/**
 * Un intento de comprar un paquete. Su id es el `external_reference` opaco ante la pasarela: la organización y las
 * unidades se leen de AQUÍ, nunca del texto que viaja por fuera. Copia las unidades y el precio del paquete: un
 * cambio posterior del catálogo no altera una compra ya hecha.
 */
export const creditTopup = pgTable(
  "credit_topup",
  {
    id: text("id").primaryKey(), // prefix: 'crt'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    packId: text("pack_id").references(() => creditPack.id),
    units: integer("units").notNull(),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    status: text("status", { enum: ["pending", "paid", "failed", "abandoned", "refunded"] }).notNull().default("pending"),
    /** Id del pago en la pasarela (nombre heredado del Paso 2). Con Culqi: el id de la orden pagada. */
    mpPaymentId: text("mp_payment_id"),
    /** Pasarela con la que se cobra ('culqi'). */
    gateway: text("gateway"),
    /** Id de la orden en la pasarela: la compra se reconoce por él y por su `order_number` (= id de la compra). */
    gatewayOrderId: text("gateway_order_id"),
    /** Id del cargo, necesario para reembolsar. Se aprende al confirmar el pago. */
    gatewayChargeId: text("gateway_charge_id"),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    completedAt: timestamp("completed_at"),
  },
  (t) => [
    index("credit_topup_org_created_idx").on(t.organizationId, t.createdAt),
    uniqueIndex("credit_topup_mp_payment_uq").on(t.mpPaymentId).where(sql`${t.mpPaymentId} is not null`),
    uniqueIndex("credit_topup_gateway_order_uq").on(t.gatewayOrderId).where(sql`${t.gatewayOrderId} is not null`),
    index("credit_topup_gateway_charge_idx").on(t.gatewayChargeId),
    check("credit_topup_units_pos", sql`${t.units} > 0`),
  ]
);

/**
 * Qué avisos de saldo ya se mandaron: uno por organización, periodo y umbral. Quien avisa «reclama» la fila primero
 * (`INSERT … ON CONFLICT DO NOTHING`): si la reclamó, manda; si no, otro ya lo hizo. Así un barrido que corre dos
 * veces, o dos turnos simultáneos, no avisan dos veces.
 */
export const creditAlert = pgTable(
  "credit_alert",
  {
    id: text("id").primaryKey(), // prefix: 'cral'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    periodStart: timestamp("period_start").notNull(),
    threshold: text("threshold", { enum: ["warn80", "exhausted", "zero"] }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("credit_alert_org_period_threshold_uq").on(t.organizationId, t.periodStart, t.threshold)]
);

/**
 * 049 — Una corrida del análisis de conversaciones reales (Laboratorio → Analizar conversaciones). Guarda SOLO
 * agregados y el informe redactado por el modelo — jamás copias de los chats. Una corrida activa por organización
 * (índice parcial) y caduca a los 90 días (`expires_at`).
 */
export const conversationAnalysisRun = pgTable(
  "conversation_analysis_run",
  {
    id: text("id").primaryKey(), // prefix: 'can'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["running", "done", "failed"] })
      .notNull()
      .default("running"),
    /** Quién la lanzó y confirmó el aviso (id de usuario; sin FK: la corrida sobrevive a la baja de la persona). */
    startedBy: text("started_by"),
    /** Ventana, tope y semilla de la muestra: lo que hace reproducible la selección. */
    params: jsonb("params").$type<Record<string, unknown>>().notNull(),
    /** Candidatas elegibles, elegidas, analizadas y omitidas, y la cuenta por estrato. */
    candidates: integer("candidates").notNull().default(0),
    selected: integer("selected").notNull().default(0),
    analyzed: integer("analyzed").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    strata: jsonb("strata").$type<Record<string, unknown>>(),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    /** El informe (estilo, cierre, fricciones, conteos): agregados, sin texto de chats. */
    report: jsonb("report").$type<Record<string, unknown>>(),
    /** Código corto del fallo (`pocas_conversaciones`, `ia_no_configurada`, `interrumpida`, …). */
    error: text("error"),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    finishedAt: timestamp("finished_at"),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("conversation_analysis_run_org_running_uq")
      .on(t.organizationId)
      .where(sql`${t.status} = 'running'`),
    index("conversation_analysis_run_org_idx").on(t.organizationId, t.startedAt),
  ]
);

/**
 * 049 — Una propuesta de mejora del análisis. SIEMPRE un borrador: `proposed` hasta que una persona (dueño o
 * administrador) la aplica, la marca revisada o la descarta. `decided_by`/`decided_at` son el registro de quién decidió.
 */
export const conversationAnalysisProposal = pgTable(
  "conversation_analysis_proposal",
  {
    id: text("id").primaryKey(), // prefix: 'cap'
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    runId: text("run_id")
      .notNull()
      .references(() => conversationAnalysisRun.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["kb_qa", "tono", "saludo", "regla_escalado", "regla_agenda", "instrucciones", "calificacion", "objeciones", "contexto"],
    }).notNull(),
    title: text("title").notNull(),
    reason: text("reason").notNull().default(""),
    /** En cuántas de las conversaciones analizadas se apoya. */
    evidenceCount: integer("evidence_count").notNull().default(0),
    /** `{ pregunta, respuesta }` para `kb_qa`; `{ texto, … }` para el resto (los estructurados traen además su lista). */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status", { enum: ["proposed", "applied", "reviewed", "dismissed", "reverted"] })
      .notNull()
      .default("proposed"),
    /** La entrada de la base de conocimiento que creó, si fue `kb_qa` aplicada. */
    appliedKbEntryId: text("applied_kb_entry_id"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at"),
    /**
     * 0118 — La versión anterior, guardada en la MISMA transacción que aplica: `{ campo, anterior, aplicado }`
     * (`campo` = columna de `agent_profile` o `kb`). Con ella se revierte, y solo si el campo sigue valiendo `aplicado`.
     */
    appliedSnapshot: jsonb("applied_snapshot").$type<{ campo: string; anterior: string | null; aplicado: string | null }>(),
    revertedBy: text("reverted_by"),
    revertedAt: timestamp("reverted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("conversation_analysis_proposal_run_idx").on(t.organizationId, t.runId)]
);
