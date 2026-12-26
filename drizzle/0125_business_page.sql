CREATE TABLE "business_page" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'paused' NOT NULL,
	"tagline" text,
	"cover_media_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"item_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"staff_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"about_text" text,
	"policies_text" text,
	"address_text" text,
	"map_url" text,
	"phone" text,
	"whatsapp" text,
	"email" text,
	"socials" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"hidden_blocks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "business_page_status_ck" CHECK ("business_page"."status" in ('active', 'paused'))
);
--> statement-breakpoint
ALTER TABLE "business_page" ADD CONSTRAINT "business_page_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "business_page_org_uq" ON "business_page" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_page_slug_uq" ON "business_page" USING btree ("slug");