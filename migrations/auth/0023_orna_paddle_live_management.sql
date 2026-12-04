-- Live-only reconciliation scheduling and mutation reservations. No data backfill.
ALTER TABLE orna_payment_identities ADD COLUMN reconcile_after_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orna_payment_identities ADD COLUMN downgrade_effective_at INTEGER;
ALTER TABLE orna_subscriptions ADD COLUMN pending_downgrade_at INTEGER;
CREATE INDEX orna_payment_identities_due ON orna_payment_identities(provider,reconcile_after_at,user_id);
CREATE TABLE orna_paddle_live_mutations (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL UNIQUE,
  operation TEXT NOT NULL CHECK(operation IN ('cancel','change')),
  target_plan TEXT CHECK(target_plan IN ('plus','pro')),
  source_version INTEGER,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
