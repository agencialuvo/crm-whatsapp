CREATE TABLE "combo_service" (
	"organization_id" text NOT NULL,
	"combo_id" text NOT NULL,
	"service_id" text NOT NULL,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	CONSTRAINT "combo_service_combo_id_service_id_pk" PRIMARY KEY("combo_id","service_id")
);
--> statement-breakpoint
ALTER TABLE "combo_service" ADD CONSTRAINT "combo_service_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "combo_service" ADD CONSTRAINT "combo_service_combo_id_combo_id_fk" FOREIGN KEY ("combo_id") REFERENCES "public"."combo"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "combo_service" ADD CONSTRAINT "combo_service_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "combo_service_org_idx" ON "combo_service" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "combo_service_service_idx" ON "combo_service" USING btree ("service_id");
