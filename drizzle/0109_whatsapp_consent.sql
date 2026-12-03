ALTER TABLE "contact" ADD COLUMN "whatsapp_consent_at" timestamp;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "whatsapp_consent_source" text;--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "whatsapp_consent_by" text;--> statement-breakpoint
ALTER TABLE "contact" ADD CONSTRAINT "contact_whatsapp_consent_by_user_id_fk" FOREIGN KEY ("whatsapp_consent_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;