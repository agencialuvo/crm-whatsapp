ALTER TABLE "automation_flow" ADD COLUMN IF NOT EXISTS "hold_agent" boolean DEFAULT false NOT NULL;
