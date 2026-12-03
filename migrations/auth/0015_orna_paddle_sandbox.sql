-- Isolated test billing only. Never referenced by production entitlements.
CREATE TABLE orna_paddle_sandbox_checkout (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL UNIQUE,
  requested_plan TEXT NOT NULL CHECK(requested_plan IN ('plus','pro')),
  transaction_id TEXT UNIQUE,
  customer_id TEXT UNIQUE,
  subscription_id TEXT UNIQUE,
  plan TEXT CHECK(plan IN ('plus','pro')),
  status TEXT NOT NULL DEFAULT 'creating' CHECK(status IN ('creating','awaiting_payment','active','past_due','canceled','paused','trialing')),
  period_start_at INTEGER,
  period_end_at INTEGER,
  provider_updated_at INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK(cancel_at_period_end IN (0,1)),
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE orna_paddle_sandbox_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  received_at INTEGER NOT NULL
) WITHOUT ROWID;
