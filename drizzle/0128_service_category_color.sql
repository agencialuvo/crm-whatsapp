CREATE TABLE "service_category_color" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"color_hex" text NOT NULL,
	"color_mode" text DEFAULT 'soft' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "service_category_color_hex" CHECK ("service_category_color"."color_hex" ~ '^#[0-9A-F]{6}$'),
	CONSTRAINT "service_category_color_mode" CHECK ("service_category_color"."color_mode" in ('auto', 'solid', 'soft'))
);
--> statement-breakpoint
ALTER TABLE "service_category_color" ADD CONSTRAINT "service_category_color_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "service_category_color_org_key_uq" ON "service_category_color" USING btree ("organization_id","name_key");