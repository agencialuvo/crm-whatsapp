ALTER TABLE "business_page" ADD COLUMN "health_rules" jsonb DEFAULT '{"keys":[],"custom":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "business_page" ADD COLUMN "amenities" jsonb DEFAULT '{"keys":[],"custom":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "business_page" ADD COLUMN "work_media_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;