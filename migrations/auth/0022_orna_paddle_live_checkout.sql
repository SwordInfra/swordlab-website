-- Production-only reservations and durable event inbox. Additive, no backfill.
CREATE TABLE orna_paddle_live_checkout (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL UNIQUE,
  requested_plan TEXT NOT NULL CHECK(requested_plan IN ('plus','pro')),
  transaction_id TEXT UNIQUE,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE orna_paddle_live_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  retry_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  processed_at INTEGER
) WITHOUT ROWID;
CREATE INDEX orna_paddle_live_events_due ON orna_paddle_live_events(retry_at,event_id) WHERE processed_at IS NULL;
