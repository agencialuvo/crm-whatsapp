CREATE TABLE "conversation_analysis_proposal" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"run_id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"evidence_count" integer DEFAULT 0 NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"applied_kb_entry_id" text,
	"decided_by" text,
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversation_analysis_run" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"started_by" text,
	"params" jsonb NOT NULL,
	"candidates" integer DEFAULT 0 NOT NULL,
	"selected" integer DEFAULT 0 NOT NULL,
	"analyzed" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"strata" jsonb,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"report" jsonb,
	"error" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
ALTER TABLE "conversation_analysis_proposal" ADD CONSTRAINT "conversation_analysis_proposal_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_analysis_proposal" ADD CONSTRAINT "conversation_analysis_proposal_run_id_conversation_analysis_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."conversation_analysis_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_analysis_run" ADD CONSTRAINT "conversation_analysis_run_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_analysis_proposal_run_idx" ON "conversation_analysis_proposal" USING btree ("organization_id","run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_analysis_run_org_running_uq" ON "conversation_analysis_run" USING btree ("organization_id") WHERE "conversation_analysis_run"."status" = 'running';--> statement-breakpoint
CREATE INDEX "conversation_analysis_run_org_idx" ON "conversation_analysis_run" USING btree ("organization_id","started_at");