ALTER TABLE "booking" ADD COLUMN "form_answers" jsonb;--> statement-breakpoint
ALTER TABLE "event_type" ADD COLUMN "questions" jsonb DEFAULT '[]'::jsonb NOT NULL;