CREATE TABLE "booking_change" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"booking_id" text NOT NULL,
	"kind" text NOT NULL,
	"actor" text NOT NULL,
	"from_at" timestamp,
	"to_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "booking_change_kind_ck" CHECK ("booking_change"."kind" in ('created', 'rescheduled', 'cancelled')),
	CONSTRAINT "booking_change_actor_ck" CHECK ("booking_change"."actor" in ('client', 'team', 'system'))
);
--> statement-breakpoint
ALTER TABLE "event_type" ADD COLUMN "allow_client_cancel" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "event_type" ADD COLUMN "allow_client_reschedule" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "event_type" ADD COLUMN "self_service_cutoff_minutes" integer DEFAULT 1440 NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_change" ADD CONSTRAINT "booking_change_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_change" ADD CONSTRAINT "booking_change_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_change_booking_idx" ON "booking_change" USING btree ("organization_id","booking_id","created_at");--> statement-breakpoint
ALTER TABLE "event_type" ADD CONSTRAINT "event_type_selfservice_ck" CHECK ("event_type"."self_service_cutoff_minutes" between 0 and 43200);