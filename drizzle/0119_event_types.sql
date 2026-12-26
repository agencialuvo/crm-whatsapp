CREATE TABLE "event_type" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"color" text,
	"status" text DEFAULT 'active' NOT NULL,
	"modality" text DEFAULT 'in_person' NOT NULL,
	"location_text" text,
	"meeting_url" text,
	"call_phone" text,
	"duration_minutes" integer DEFAULT 30 NOT NULL,
	"buffer_before_minutes" integer DEFAULT 0 NOT NULL,
	"buffer_after_minutes" integer DEFAULT 0 NOT NULL,
	"min_notice_minutes" integer DEFAULT 120 NOT NULL,
	"max_advance_days" integer DEFAULT 30 NOT NULL,
	"daily_booking_limit" integer,
	"assignment_mode" text DEFAULT 'auto' NOT NULL,
	"staff_id" text,
	"service_id" text,
	"pricing_mode" text DEFAULT 'free' NOT NULL,
	"price_cents" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'PEN' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "event_type_status_ck" CHECK ("event_type"."status" in ('active', 'paused')),
	CONSTRAINT "event_type_modality_ck" CHECK ("event_type"."modality" in ('in_person', 'video_call', 'call_whatsapp')),
	CONSTRAINT "event_type_assignment_ck" CHECK ("event_type"."assignment_mode" in ('auto', 'specific')),
	CONSTRAINT "event_type_pricing_ck" CHECK ("event_type"."pricing_mode" in ('free', 'deposit', 'full_payment')),
	CONSTRAINT "event_type_duration_ck" CHECK ("event_type"."duration_minutes" between 5 and 480),
	CONSTRAINT "event_type_buffers_ck" CHECK ("event_type"."buffer_before_minutes" between 0 and 240 and "event_type"."buffer_after_minutes" between 0 and 240),
	CONSTRAINT "event_type_notice_ck" CHECK ("event_type"."min_notice_minutes" between 0 and 43200),
	CONSTRAINT "event_type_advance_ck" CHECK ("event_type"."max_advance_days" between 1 and 365),
	CONSTRAINT "event_type_daily_ck" CHECK ("event_type"."daily_booking_limit" is null or "event_type"."daily_booking_limit" between 1 and 200),
	CONSTRAINT "event_type_price_ck" CHECK ("event_type"."price_cents" >= 0 and ("event_type"."pricing_mode" = 'free' or "event_type"."price_cents" > 0) and ("event_type"."pricing_mode" <> 'free' or "event_type"."price_cents" = 0))
);
--> statement-breakpoint
ALTER TABLE "booking" ADD COLUMN "event_type_id" text;--> statement-breakpoint
ALTER TABLE "event_type" ADD CONSTRAINT "event_type_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_type" ADD CONSTRAINT "event_type_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_type" ADD CONSTRAINT "event_type_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_type_org_slug_uq" ON "event_type" USING btree ("organization_id","slug");--> statement-breakpoint
CREATE INDEX "event_type_org_idx" ON "event_type" USING btree ("organization_id","status");--> statement-breakpoint
ALTER TABLE "booking" ADD CONSTRAINT "booking_event_type_id_event_type_id_fk" FOREIGN KEY ("event_type_id") REFERENCES "public"."event_type"("id") ON DELETE set null ON UPDATE no action;