-- 0106: los indices unicos (organization_id, id) van PRIMERO: son el destino de las claves foraneas compuestas
-- de las galerias y Postgres exige que existan antes (drizzle-kit los genera al final).
CREATE UNIQUE INDEX "combo_org_id_uq" ON "combo" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "media_library_item_org_id_uq" ON "media_library_item" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_org_id_uq" ON "service" USING btree ("organization_id","id");--> statement-breakpoint
CREATE TABLE "combo_media" (
	"organization_id" text NOT NULL,
	"combo_id" text NOT NULL,
	"media_id" text NOT NULL,
	"sort_order" smallint NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "combo_media_combo_id_media_id_pk" PRIMARY KEY("combo_id","media_id"),
	CONSTRAINT "combo_media_order_ck" CHECK ("combo_media"."sort_order" between 0 and 5)
);
--> statement-breakpoint
CREATE TABLE "service_media" (
	"organization_id" text NOT NULL,
	"service_id" text NOT NULL,
	"media_id" text NOT NULL,
	"sort_order" smallint NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "service_media_service_id_media_id_pk" PRIMARY KEY("service_id","media_id"),
	CONSTRAINT "service_media_order_ck" CHECK ("service_media"."sort_order" between 0 and 5)
);
--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "reply_coalesce_ms" integer;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "reply_part_pause_ms" integer;--> statement-breakpoint
ALTER TABLE "agent_profile" ADD COLUMN "typing_indicator" boolean;--> statement-breakpoint
ALTER TABLE "combo_media" ADD CONSTRAINT "combo_media_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "combo_media" ADD CONSTRAINT "combo_media_combo_fk" FOREIGN KEY ("organization_id","combo_id") REFERENCES "public"."combo"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "combo_media" ADD CONSTRAINT "combo_media_media_fk" FOREIGN KEY ("organization_id","media_id") REFERENCES "public"."media_library_item"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_media" ADD CONSTRAINT "service_media_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_media" ADD CONSTRAINT "service_media_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."service"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_media" ADD CONSTRAINT "service_media_media_fk" FOREIGN KEY ("organization_id","media_id") REFERENCES "public"."media_library_item"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "combo_media_order_uq" ON "combo_media" USING btree ("combo_id","sort_order");--> statement-breakpoint
CREATE INDEX "combo_media_org_media_idx" ON "combo_media" USING btree ("organization_id","media_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_media_order_uq" ON "service_media" USING btree ("service_id","sort_order");--> statement-breakpoint
CREATE INDEX "service_media_org_media_idx" ON "service_media" USING btree ("organization_id","media_id");--> statement-breakpoint
ALTER TABLE "agent_profile" ADD CONSTRAINT "agent_profile_reply_coalesce_ck" CHECK ("agent_profile"."reply_coalesce_ms" is null or "agent_profile"."reply_coalesce_ms" between 0 and 20000);--> statement-breakpoint
ALTER TABLE "agent_profile" ADD CONSTRAINT "agent_profile_reply_part_pause_ck" CHECK ("agent_profile"."reply_part_pause_ms" is null or "agent_profile"."reply_part_pause_ms" between 0 and 5000);