import { CreditsBadge } from "@/components/credits/credits-badge";
import { NotificationBell } from "@/components/notifications/notification-bell";

/**
 * Lo que va en la esquina superior derecha de cada pantalla: el indicador de monedas y, justo después, la campanita.
 * Las pantallas montan ESTA pieza en vez de la campanita sola, así el indicador aparece donde ya estaba la campanita.
 */
export function HeaderTools() {
  return (
    <div className="flex items-center gap-2" data-testid="header-tools">
      <CreditsBadge />
      <NotificationBell />
    </div>
  );
}
