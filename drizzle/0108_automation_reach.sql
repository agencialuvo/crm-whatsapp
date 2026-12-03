ALTER TABLE "automation_execution_log" ADD COLUMN "skip_key" text;--> statement-breakpoint
ALTER TABLE "automation_flow" ADD COLUMN "reach_without_chat_since" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_log_skip_uq" ON "automation_execution_log" USING btree ("organization_id","flow_id","contact_id","skip_key") WHERE "automation_execution_log"."status" = 'skipped';