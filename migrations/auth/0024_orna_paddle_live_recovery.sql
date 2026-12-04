-- Preserve the previous, terminal subscription and bound customer during a
-- replacement checkout. No existing account or subscription is backfilled.
ALTER TABLE orna_paddle_live_checkout ADD COLUMN replaces_subscription_id TEXT;
ALTER TABLE orna_paddle_live_checkout ADD COLUMN bound_customer_id TEXT;
