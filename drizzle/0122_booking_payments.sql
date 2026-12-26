CREATE TABLE "booking_payment" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"booking_id" text NOT NULL,
	"provider" text DEFAULT 'manual' NOT NULL,
	"mode" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reference" text,
	"confirmed_by" text,
	"paid_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "booking_payment_mode_ck" CHECK ("booking_payment"."mode" in ('deposit', 'full_payment')),
	CONSTRAINT "booking_payment_status_ck" CHECK ("booking_payment"."status" in ('pending', 'paid', 'failed', 'expired', 'cancelled')),
	CONSTRAINT "booking_payment_amount_ck" CHECK ("booking_payment"."amount_cents" > 0)
);
--> statement-breakpoint
DROP INDEX "booking_org_active_slot_uq";--> statement-breakpoint
ALTER TABLE "booking" ADD COLUMN "hold_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "event_type" ADD COLUMN "payment_instructions" text;--> statement-breakpoint
ALTER TABLE "event_type" ADD COLUMN "payment_hold_minutes" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_payment" ADD CONSTRAINT "booking_payment_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_payment" ADD CONSTRAINT "booking_payment_booking_id_booking_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."booking"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "booking_payment_booking_uq" ON "booking_payment" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "booking_payment_org_idx" ON "booking_payment" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "booking_hold_due_idx" ON "booking" USING btree ("hold_expires_at") WHERE "booking"."status" = 'pendiente_pago';--> statement-breakpoint
CREATE UNIQUE INDEX "booking_org_active_slot_uq" ON "booking" USING btree ("organization_id","scheduled_at",coalesce("staff_id", '')) WHERE "booking"."status" in ('agendada','realizada','pendiente_pago') and "booking"."is_test" = false and "booking"."busy_source" is null;--> statement-breakpoint
ALTER TABLE "event_type" ADD CONSTRAINT "event_type_hold_ck" CHECK ("event_type"."payment_hold_minutes" between 5 and 120);