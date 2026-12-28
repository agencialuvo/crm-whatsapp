CREATE TABLE "segment_campaign" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'borrador' NOT NULL,
	"purpose" text DEFAULT 'seguimiento' NOT NULL,
	"require_consent" boolean DEFAULT false NOT NULL,
	"flow_id" text,
	"filters" jsonb NOT NULL,
	"audience" jsonb NOT NULL,
	"batch_size" integer DEFAULT 10 NOT NULL,
	"interval_seconds" integer DEFAULT 300 NOT NULL,
	"max_recipients" integer DEFAULT 500 NOT NULL,
	"scheduled_for" timestamp,
	"next_batch_at" timestamp,
	"launched_at" timestamp,
	"paused_at" timestamp,
	"pause_reason" text,
	"finished_at" timestamp,
	"created_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "segment_campaign_recipient" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"status" text DEFAULT 'pendiente' NOT NULL,
	"reason" text,
	"detail" text,
	"via" text,
	"position" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"queued_at" timestamp,
	"resolved_at" timestamp,
	"converted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "segment_campaign" ADD CONSTRAINT "segment_campaign_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_campaign" ADD CONSTRAINT "segment_campaign_flow_id_automation_flow_id_fk" FOREIGN KEY ("flow_id") REFERENCES "public"."automation_flow"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_campaign" ADD CONSTRAINT "segment_campaign_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_campaign_recipient" ADD CONSTRAINT "segment_campaign_recipient_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_campaign_recipient" ADD CONSTRAINT "segment_campaign_recipient_campaign_id_segment_campaign_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."segment_campaign"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "segment_campaign_recipient" ADD CONSTRAINT "segment_campaign_recipient_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "segment_campaign_org_idx" ON "segment_campaign" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "segment_campaign_due_idx" ON "segment_campaign" USING btree ("status","next_batch_at");--> statement-breakpoint
CREATE UNIQUE INDEX "segment_campaign_recipient_uq" ON "segment_campaign_recipient" USING btree ("campaign_id","contact_id");--> statement-breakpoint
CREATE INDEX "segment_campaign_recipient_status_idx" ON "segment_campaign_recipient" USING btree ("campaign_id","status","position");--> statement-breakpoint
CREATE INDEX "segment_campaign_recipient_org_contact_idx" ON "segment_campaign_recipient" USING btree ("organization_id","contact_id");