CREATE TABLE "contact_interest" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"service_id" text,
	"combo_id" text,
	"source" text NOT NULL,
	"source_ref" text,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "contact_interest_one_target" CHECK (("contact_interest"."service_id" is not null and "contact_interest"."combo_id" is null) or ("contact_interest"."service_id" is null and "contact_interest"."combo_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "contact_interest" ADD CONSTRAINT "contact_interest_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_interest" ADD CONSTRAINT "contact_interest_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_interest" ADD CONSTRAINT "contact_interest_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_interest" ADD CONSTRAINT "contact_interest_combo_id_combo_id_fk" FOREIGN KEY ("combo_id") REFERENCES "public"."combo"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_interest_service_uq" ON "contact_interest" USING btree ("organization_id","contact_id","service_id","source") WHERE "contact_interest"."service_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "contact_interest_combo_uq" ON "contact_interest" USING btree ("organization_id","contact_id","combo_id","source") WHERE "contact_interest"."combo_id" is not null;--> statement-breakpoint
CREATE INDEX "contact_interest_org_contact_idx" ON "contact_interest" USING btree ("organization_id","contact_id");