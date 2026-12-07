import { withSuperAdmin } from "@/lib/auth/super-admin";
import { planQuotasOverview } from "@/server/super-admin/credits";

export const dynamic = "force-dynamic";

/** Los planes con su cuota mensual de monedas (la guardada y la que rige). Solo Super Admin. */
export const GET = withSuperAdmin(async () => Response.json({ plans: await planQuotasOverview() }));
