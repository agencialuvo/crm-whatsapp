ALTER TABLE "offered_slot" ADD COLUMN "service_id" text;--> statement-breakpoint
ALTER TABLE "offered_slot" ADD COLUMN "combo_id" text;--> statement-breakpoint
ALTER TABLE "offered_slot" ADD COLUMN "duration_minutes" integer;--> statement-breakpoint
ALTER TABLE "offered_slot" ADD COLUMN "staff_id" text;--> statement-breakpoint
ALTER TABLE "offered_slot" ADD CONSTRAINT "offered_slot_service_id_service_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."service"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offered_slot" ADD CONSTRAINT "offered_slot_combo_id_combo_id_fk" FOREIGN KEY ("combo_id") REFERENCES "public"."combo"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offered_slot" ADD CONSTRAINT "offered_slot_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE set null ON UPDATE no action;