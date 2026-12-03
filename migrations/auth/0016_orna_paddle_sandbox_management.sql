-- Sandbox-only mutation fence. Never grants production entitlements.
CREATE TABLE orna_paddle_sandbox_changes (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES orna_paddle_sandbox_checkout(user_id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL UNIQUE,
  target_plan TEXT NOT NULL CHECK(target_plan IN ('plus','pro')),
  source_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
