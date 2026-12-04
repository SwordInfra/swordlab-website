-- Complimentary entitlements are independent of provider-owned subscriptions.
CREATE TABLE orna_admin_grants (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK(plan IN ('plus','pro')),
  started_at INTEGER NOT NULL CHECK(typeof(started_at)='integer' AND started_at>=0),
  ends_at INTEGER NOT NULL CHECK(typeof(ends_at)='integer' AND ends_at>started_at),
  updated_by TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE orna_admin_grant_audit (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  previous_plan TEXT,
  previous_ends_at INTEGER,
  plan TEXT NOT NULL CHECK(plan IN ('free','plus','pro')),
  ends_at INTEGER,
  reason TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX orna_admin_grant_audit_user ON orna_admin_grant_audit(user_id,changed_at);
