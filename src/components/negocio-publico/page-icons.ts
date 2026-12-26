import {
  Accessibility, Armchair, Baby, Car, Check, Coffee, CreditCard, Droplets, Hand, Music, PawPrint, SprayCan,
  ShieldCheck, Snowflake, Thermometer, Trash2, Tv, Users, Wifi, Wind, Bath,
  type LucideIcon,
} from "lucide-react";

/** El ícono de cada opción rápida (Etapa 2). Una opción propia, o sin ícono, usa la marca de verificación. */
const ICONS: Record<string, LucideIcon> = {
  // Normas de salud y seguridad
  disinfection: SprayCan,
  handwash: Hand,
  single_use: Trash2,
  masks: ShieldCheck,
  ventilation: Wind,
  capacity: Users,
  temperature: Thermometer,
  sanitizer: Droplets,
  // Comodidades
  wifi: Wifi,
  parking: Car,
  accessible: Accessibility,
  ac: Snowflake,
  drinks: Coffee,
  kids: Baby,
  pets: PawPrint,
  cards: CreditCard,
  waiting: Armchair,
  tv: Tv,
  music: Music,
  restroom: Bath,
};

export const iconForOption = (key: string | null): LucideIcon => (key && ICONS[key]) || Check;
