ALTER TABLE "conversation_analysis_proposal" ADD COLUMN "applied_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "conversation_analysis_proposal" ADD COLUMN "reverted_by" text;--> statement-breakpoint
ALTER TABLE "conversation_analysis_proposal" ADD COLUMN "reverted_at" timestamp;