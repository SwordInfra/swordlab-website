-- Orna-specific billing state. Additive; no changes to existing accounts,
-- cloud data, or settings. No rows are backfilled and no trial is activated.
CREATE TABLE orna_subscriptions (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK(plan IN ('plus','pro')),
  status TEXT NOT NULL CHECK(status IN ('pending','active','past_due','canceled')),
  period_start_at INTEGER NOT NULL CHECK(typeof(period_start_at)='integer' AND period_start_at>=0),
  period_end_at INTEGER NOT NULL CHECK(typeof(period_end_at)='integer' AND period_end_at>period_start_at),
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK(cancel_at_period_end IN (0,1)),
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=0)
) WITHOUT ROWID;
CREATE TABLE orna_trials (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL CHECK(typeof(started_at)='integer' AND started_at>=0),
  ends_at INTEGER NOT NULL CHECK(typeof(ends_at)='integer' AND ends_at-started_at=604800000)
) WITHOUT ROWID;
