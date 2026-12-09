ALTER TABLE "customer_loyalty_card" ADD COLUMN IF NOT EXISTS "reward_unlocks" jsonb DEFAULT '{}'::jsonb NOT NULL;
