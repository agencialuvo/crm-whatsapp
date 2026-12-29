ALTER TABLE "segment_campaign_recipient" ADD COLUMN "response" text;--> statement-breakpoint
ALTER TABLE "segment_campaign_recipient" ADD COLUMN "responded_at" timestamp;--> statement-breakpoint
ALTER TABLE "template" ADD COLUMN "buttons" jsonb;