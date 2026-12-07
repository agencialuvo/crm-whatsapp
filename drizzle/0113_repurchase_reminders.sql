CREATE TABLE "repurchase_reminder" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"contact_id" text NOT NULL,
	"last_visit" text NOT NULL,
	"status" text NOT NULL,
	"cycle_days" real NOT NULL,
	"cycle_source" text NOT NULL,
	"days_since" integer NOT NULL,
	"channel" text NOT NULL,
	"origin" text NOT NULL,
	"outcome" text NOT NULL,
	"flow_id" text,
	"user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repurchase_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"auto_enabled" boolean DEFAULT false NOT NULL,
	"flow_id" text,
	"cooldown_days" integer DEFAULT 14 NOT NULL,
	"include_soon" boolean DEFAULT false NOT NULL,
	"send_hour" integer DEFAULT 10 NOT NULL,
	"last_auto_run_on" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "repurchase_reminder" ADD CONSTRAINT "repurchase_reminder_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repurchase_reminder" ADD CONSTRAINT "repurchase_reminder_contact_id_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contact"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repurchase_reminder" ADD CONSTRAINT "repurchase_reminder_flow_id_automation_flow_id_fk" FOREIGN KEY ("flow_id") REFERENCES "public"."automation_flow"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repurchase_reminder" ADD CONSTRAINT "repurchase_reminder_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repurchase_settings" ADD CONSTRAINT "repurchase_settings_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repurchase_settings" ADD CONSTRAINT "repurchase_settings_flow_id_automation_flow_id_fk" FOREIGN KEY ("flow_id") REFERENCES "public"."automation_flow"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repurchase_reminder_org_contact_visit_uq" ON "repurchase_reminder" USING btree ("organization_id","contact_id","last_visit");--> statement-breakpoint
CREATE INDEX "repurchase_reminder_org_contact_idx" ON "repurchase_reminder" USING btree ("organization_id","contact_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "repurchase_settings_org_uq" ON "repurchase_settings" USING btree ("organization_id");