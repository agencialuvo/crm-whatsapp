import type { CategoryColorMode } from "@/lib/category-color";
import type { FormAnswerItem } from "@/lib/event-form";
import type { EstadoEnvio, EstadoVariante } from "@/lib/medios";
import type { NoStampReason, SaleLoyaltyDto } from "@/lib/loyalty";
import type { CommissionSource } from "@/lib/salon/commission";
import type { FunnelPointDto, FunnelTotalsDto } from "@/lib/salon/funnel";
import type { BreakEvenDto } from "@/lib/salon/break-even";
import type {
  BirthdayFlowStats,
  BirthdayKpis,
  BirthdayRowState,
  RescueBlock,
  RescueSummary,
} from "@/lib/salon/birthday-campaign";
import type { RescueSettings } from "@/lib/salon/birthday-rescue";
import type { RepurchaseDto } from "@/lib/salon/insights";
import type { PaymentMethod, PriceMode, ScheduleDay } from "@/lib/salon/schemas";

/**
 * Módulo SALON — lo que viaja entre la API y las pantallas.
 *
 * Vive en `lib/` (no en `server/`) para que el cliente tipe sus respuestas sin
 * arrastrar la base de datos al bundle. Dinero en centavos; instantes en ISO
 * UTC; las horas "de pared" ya vienen resueltas en la zona del negocio.
 */

export type ServiceDto = {
  id: string;
  name: string;
  description: string | null;
  /** Categoría con la que la Página de negocio agrupa los servicios; `null` = sin categoría. */
  category: string | null;
  /** Modalidad del botón en la Página de negocio: «Agendar cita» (por defecto) o «Por WhatsApp». */
  bookingAction: "book" | "whatsapp";
  /** Otros servicios que el cliente puede sumar al reservar («Extras disponibles»). Vacío = ninguno. */
  extraIds: string[];
  /** Con precio variable, solo una referencia (0 = ninguna). */
  priceCents: number;
  /** `fixed`: precio del catálogo. `variable`: el monto se escribe al vender. */
  priceMode: PriceMode;
  /** `null` = sin duración definida: la agenda usa su franja estándar. */
  durationMinutes: number | null;
  /** `null` = sin comisión definida para el servicio. */
  defaultCommissionPercentage: number | null;
  active: boolean;
  /** Imagen de la biblioteca de Medios (id y su URL), o `null`. */
  imageMediaId: string | null;
  imageUrl: string | null;
  /** Profesionales que lo dan. Vacío = TODO el equipo. */
  staffIds: string[];
  /** 0106 — Galería del agente (hasta 6), en orden. Aparte de la portada (`imageMediaId`). */
  gallery: CatalogGalleryItemDto[];
};

export type ComboDto = {
  id: string;
  name: string;
  /** Vacío si no se escribió (es opcional). */
  description: string;
  priceCents: number;
  /** `null` = sin duración definida: la agenda usa su franja estándar. */
  durationMinutes: number | null;
  keywordTrigger: string | null;
  active: boolean;
  imageMediaId: string | null;
  imageUrl: string | null;
  /** Profesionales que la dan. Vacío = TODO el equipo. */
  staffIds: string[];
  /** Servicios que incluye, en orden. Vacío = la oferta no se arma con servicios (vale por sí sola). */
  serviceIds: string[];
  /** 0106 — Galería del agente (hasta 6), en orden. Aparte de la portada (`imageMediaId`). */
  gallery: CatalogGalleryItemDto[];
};

/**
 * 0106 — Un medio de la galería de un servicio u oferta, en su posición. Trae lo justo para pintarlo y avisar de su
 * estado para WhatsApp (los mismos campos que `MedioDto`).
 */
export type CatalogGalleryItemDto = {
  mediaId: string;
  nombre: string;
  tipo: "image" | "video" | "document";
  /** `/api/medios/<id>/archivo` (con R2 redirige a una URL firmada). */
  ruta: string;
  envio: EstadoEnvio;
  /** La versión ligera de un video lista para WhatsApp (para la miniatura); `null` si no la hay. */
  urlVariante: string | null;
  noEnviable: boolean;
  varianteEstado: EstadoVariante;
  varianteError: string | null;
};

export type StaffDto = {
  id: string;
  name: string;
  phone: string | null;
  active: boolean;
  /** ¿Cuenta para los cupos de la agenda? (la IA y el bot solo eligen a quien sí). */
  acceptsBookings: boolean;
  globalCommissionPercentage: number | null;
  /** Solo los días con horario propio o libres; los demás siguen al negocio. */
  schedule: ScheduleDay[];
  /** Porcentajes pactados por servicio (pisan el global). */
  commissions: { serviceId: string; percentage: number }[];
  /** Foto de la biblioteca de Medios (id y su URL), o `null`. */
  imageMediaId: string | null;
  imageUrl: string | null;
};

/** Lo mínimo para armar una venta: SIN comisiones (lo ve todo el equipo). */
export type SaleOptionsDto = {
  /** `staffIds` vacío = lo da todo el equipo. */
  services: { id: string; name: string; priceCents: number; priceMode: PriceMode; durationMinutes: number | null; staffIds: string[] }[];
  combos: { id: string; name: string; priceCents: number; durationMinutes: number | null; staffIds: string[] }[];
  staff: { id: string; name: string }[];
  /** Campaña de cumpleaños (Ajustes → Marketing): decide si Caja ofrece el descuento y sobre qué servicios. */
  birthday: { enabled: boolean; percentage: number; serviceIds: string[] };
};

/** Un ítem de una venta: qué fue, lo que le tocó del total y, si es «Otro», su detalle. */
export type SaleItemDto = {
  kind: "service" | "combo";
  name: string;
  amountCents: number;
  serviceId: string | null;
  comboId: string | null;
  /** «Otro»: el cobro a criterio, con su detalle en `note`. */
  other: boolean;
  note: string | null;
  /** Servicio de precio VARIABLE: su monto se escribió al vender y al editar la venta hay que volver a darlo. */
  variable?: boolean;
};

export type SaleRowDto = {
  id: string;
  /** Instante UTC (ISO). */
  createdAt: string;
  customerName: string;
  /** El contacto de la venta (puede no haber, o haberse borrado). */
  contactId: string | null;
  /** `null` = venta sin profesional (sin comisión). `staffName` entonces es «Sin asignar». */
  staffId: string | null;
  staffName: string;
  /** El primer ítem de la venta. */
  itemKind: "service" | "combo";
  /** Los nombres de todos los ítems, unidos con « + » (una venta puede llevar varios). */
  itemName: string;
  /** Cada ítem de la venta con lo que le tocó del total cobrado. */
  items: SaleItemDto[];
  paymentMethod: PaymentMethod;
  amountCents: number;
  staffCommissionCents: number;
  businessNetCents: number;
  bookingId: string | null;
  /** Fidelidad de esta venta: si dio sello, o por qué no puede darlo (descuento de cumpleaños o canje de premio). */
  loyalty: {
    stamped: boolean;
    blocked: "birthday" | "redeemed" | null;
    /**
     * Si NO tiene sello, por qué según las reglas de hoy (`null` = cumpliría hoy pero no se reevalúa sola).
     * Ausente cuando el DTO no viene del reporte (p. ej. recién cobrada) o la venta sí tiene sello.
     */
    noStamp?: NoStampReason | null;
  };
};

/** Respuesta de cobrar: la venta y con qué regla se repartió. */
export type RegisteredSaleDto = {
  sale: SaleRowDto;
  commissionPercentage: number;
  commissionSource: CommissionSource;
  /** El sello de fidelidad de esta venta; `null` si no hubo cliente identificado o no se pudo sellar. */
  loyalty: SaleLoyaltyDto | null;
};

export type SalesReportDto = {
  /** Si el reporte se acotó a un profesional (auditoría rápida). */
  staffId: string | null;
  /**
   * ¿El negocio trabaja con equipo (hay profesionales o ventas atribuidas a uno)? Si no, las pantallas esconden
   * «Comisiones del equipo» y «Rendimiento del equipo», que siempre estarían en cero.
   */
  teamInUse: boolean;
  period: { from: string; to: string; timezone: string; days: number };
  totals: {
    count: number;
    revenueCents: number;
    commissionsCents: number;
    netCents: number;
  };
  /** Lo que se le debe a cada profesional en el periodo (cierre / pago). */
  byStaff: {
    /** `null` agrupa las ventas sin profesional (`staffName` = «Sin asignar»): así el desglose suma el total. */
    staffId: string | null;
    staffName: string;
    count: number;
    revenueCents: number;
    commissionCents: number;
    /** Lo que le queda al negocio de lo que vendió: ingresos − comisión. */
    netCents: number;
  }[];
  /** Demanda: servicios y ofertas del periodo, de los más vendidos a los menos. */
  byItem: {
    kind: "service" | "combo";
    itemId: string;
    name: string;
    count: number;
    revenueCents: number;
  }[];
  /** Cuánto entró por cada método (para cuadrar la caja). */
  byPayment: { method: PaymentMethod; count: number; amountCents: number }[];
  rows: SaleRowDto[];
  /** Se alcanzó el tope de filas: los totales cubren TODO, la tabla no. */
  truncated: boolean;
};

/** El reporte de la pantalla Caja: el de ventas más los gastos operativos del periodo. */
export type CashReportDto = SalesReportDto & {
  /** Gastos del negocio en el periodo; `null` si el reporte se acotó a un profesional (no se le asignan). */
  expensesCents: number | null;
  /** Ingresos − comisiones − gastos (sin gastos si no aplican). */
  netAfterExpensesCents: number;
};

export type BoardBooking = {
  id: string;
  kind: "session" | "block";
  status: "agendada" | "realizada" | "no_show" | "cancelada" | "pendiente_pago";
  source: "manual" | "ai" | "booking_link";
  startUtc: string;
  endUtc: string;
  /** Hora de pared del negocio, `HH:mm`. */
  time: string;
  durationMinutes: number;
  /** Con su cumpleaños (día y mes), para saber si hoy corresponde el descuento al cobrar la cita. */
  contact: { id: string; name: string; birthdayDay?: number | null; birthdayMonth?: number | null } | null;
  staffId: string | null;
  notes: string | null;
  /** Enlaces de reserva (Paso 2): las respuestas del formulario del evento. */
  formAnswers: FormAnswerItem[];
  /** El servicio u oferta para el que se agendó (si se indicó). */
  itemName: string | null;
  /** Color de la categoría del servicio en la agenda (null = sin categoría o sin color: neutro). */
  categoryColor: { hex: string; mode: CategoryColorMode } | null;
  /** Ya se cobró: no se vuelve a cobrar. */
  sold: boolean;
  /** Mejora 1: choca con lo ocupado en el Google Calendar conectado. */
  googleConflict: boolean;
};

export type BoardSlot = {
  startUtc: string;
  endUtc: string;
  time: string;
  /** Profesionales que atienden en esta franja (activos, de turno). */
  workingStaffIds: string[];
  /** Mejora 3: de turno pero ocupados en su Google Calendar (no suman cupo; su celda se ve ocupada). */
  busyStaffIds: string[];
  /**
   * Cupos de la franja: los profesionales de turno que reciben citas. Sin ningún
   * profesional dado de alta vale 1, igual que el motor de disponibilidad.
   */
  capacity: number;
  /** Citas (no bloqueos) que ocupan la franja, asignadas o no. */
  booked: number;
  /** Cupos libres = capacity − citas que gastan un cupo (sin asignar o de quien suma). 0 si hay un bloqueo. */
  free: number;
  blocked: boolean;
  past: boolean;
  /** Fila fuera del horario del negocio, solo para mostrar una cita que quedó ahí. */
  outside?: boolean;
};

export type BoardDto = {
  date: string;
  timezone: string;
  slotMinutes: number;
  /** Respiro entre citas: a qué distancia del final de una se pega la siguiente. */
  bufferMinutes: number;
  /** El negocio abre este día. */
  open: boolean;
  /** Profesionales activos; `acceptsBookings` apagado = no suma cupos (se le puede asignar a mano). */
  chairs: { id: string; name: string; acceptsBookings: boolean }[];
  slots: BoardSlot[];
  bookings: BoardBooking[];
  /** Hora local actual `HH:mm` si el día mostrado es hoy; si no, null. */
  nowTime: string | null;
};

/** Un cliente del salón: un contacto con al menos una venta en Caja. */
export type SalonClientDto = {
  id: string;
  name: string;
  phone: string | null;
  birthdayDay: number | null;
  birthdayMonth: number | null;
  notes: string | null;
  visits: number;
  /** Instante UTC (ISO) de la última venta; `null` si aún no compra. */
  lastVisitAt: string | null;
  totalCents: number;
  /** Instante UTC (ISO) en que se creó el registro; solo se muestra la fecha. */
  registeredAt: string;
};

/**
 * Una coincidencia al escribir el celular o el nombre en Caja o en el alta de un
 * cliente: cualquier contacto de WhatsApp con teléfono, sea ya cliente o no.
 */
export type ContactMatchDto = {
  id: string;
  name: string;
  phone: string;
  birthdayDay: number | null;
  birthdayMonth: number | null;
  /** `true` = ya es cliente; `false` = solo era un contacto (pasará a cliente al cobrarle). */
  salonClient: boolean;
  visits: number;
};

export type ClientHistoryRowDto = {
  id: string;
  /** Instante UTC (ISO). */
  createdAt: string;
  itemKind: "service" | "combo";
  itemName: string;
  staffName: string;
  paymentMethod: PaymentMethod;
  amountCents: number;
};

export type SalonClientDetailDto = {
  client: SalonClientDto;
  /** De la más reciente a la más antigua. */
  history: ClientHistoryRowDto[];
};

/** Un cliente que cumple años este mes, con su estado en la campaña del mes (`birthday-campaign.ts`). */
export type BirthdayClientDto = BirthdayRowState & {
  id: string;
  name: string;
  phone: string | null;
  day: number;
  /** Visitas y gasto de SIEMPRE (no solo del mes). */
  visits: number;
  totalCents: number;
  /** Paso 3 — se dio de baja de los mensajes automáticos. */
  optedOut: boolean;
  /** Paso 3 — tiene un chat real de WhatsApp al que enviar. */
  reachable: boolean;
  /** Paso 3 — por qué no entra al rescate del mes (`null` = entra). */
  rescueBlock: RescueBlock | null;
};

/** Paso 3 — el rescate de fin de mes en el Panel. */
export type BirthdayRescueDto = RescueSummary & {
  /** ¿Se puede lanzar en esta instancia? (necesita el módulo de Automatizaciones). */
  available: boolean;
  /** Flujos MANUALES encendidos con que se puede enviar (el mensaje y la plantilla los define el flujo). */
  flows: {
    id: string;
    name: string;
    /** Su mensaje felicita como si fuera el día del cumpleaños: no sirve para el rescate. */
    greetingCopy: boolean;
  }[];
  /** El beneficio en palabras («20% de descuento»): lo que pone `{{beneficio}}`. */
  benefit: string;
  /** Último día del mes («30 de noviembre»): lo que pone `{{cierre_mes}}`. */
  monthEnd: string;
  /** Ajustes del rescate (ventana, margen, automático). */
  settings: RescueSettings;
  /** Último día en que corrió el rescate automático (AAAA-MM-DD), o `null`. */
  lastAutoRunOn: string | null;
};

/** Un punto de la serie del Panel: ingresos y, con ellos, comisiones, gastos y ganancia neta. */
export type RevenuePointDto = FunnelPointDto;

/** Clientes atendidos en un periodo y cuántos de ellos ya van en 2 o más visitas. */
export type RetentionDto = {
  /** Porcentaje (0-100); `null` si en el periodo no se atendió a ningún cliente identificado. */
  rate: number | null;
  clients: number;
  returning: number;
};

/** El periodo con que se compara el actual, y sus números. */
export type DashboardComparisonDto = {
  /** `month`: el mismo tramo del mes anterior; `previous`: el periodo de igual duración justo antes. */
  kind: "month" | "previous";
  from: string;
  to: string;
  revenueCents: number;
  count: number;
  retentionRate: number | null;
  /** El embudo del periodo de comparación (mismos filtros que el actual). */
  funnel: FunnelTotalsDto;
};

/** El panel ejecutivo: reporte del periodo, citas y cumpleaños del mes. */
export type SalonDashboardDto = {
  /** Punto de equilibrio del NEGOCIO (no usa los filtros de profesional ni de servicio). */
  breakEven: BreakEvenDto;
  /** Cada cuántos días vuelve un cliente y a quién ya le toca volver. */
  repurchase: RepurchaseDto;
  /** Retención del periodo: clientes atendidos con 2 o más visitas en total. */
  retention: RetentionDto;
  comparison: DashboardComparisonDto;
  /** De ingresos a ganancia neta del periodo, con los filtros de profesional y servicio aplicados. */
  funnel: FunnelTotalsDto;
  /**
   * ¿El negocio configuró algún porcentaje de comisión (servicio, profesional o profesional × servicio)?
   * Sin reglas no hay comisión: la tarjeta lo dice en vez de enseñar un 0 % sin explicación.
   */
  commissionRulesConfigured: boolean;
  /** Ingresos y ganancia neta en el tiempo: por día (hasta 31 días), por semana (hasta 92) o por mes. */
  series: { granularity: "day" | "week" | "month"; points: RevenuePointDto[] };
  /** Sin la tabla de ventas (`rows` vacío): el panel solo muestra agregados. */
  report: SalesReportDto;
  /** Citas del periodo; `null` si esta instancia no tiene la agenda. */
  appointments: number | null;
  birthdays: {
    /** Mes actual del negocio (1-12). */
    month: number;
    /** Día de hoy en la zona del negocio, para marcar «hoy». */
    today: number;
    /** Año del cumpleaños que se mide (el de hoy en la zona del negocio). */
    year: number;
    clients: BirthdayClientDto[];
    /** KPIs del mes: cumpleañeros, contactados, agendados y quiénes aprovecharon. */
    kpis: BirthdayKpis;
    /** Desglose por automatización de cumpleaños (activas y las apagadas que este año enviaron). */
    flows: BirthdayFlowStats[];
    /** Paso 3 — rescate de fin de mes («Última oportunidad»). */
    rescue: BirthdayRescueDto;
  };
};
