-- Entitlement-based retention journal. No backfill or deletion: existing
-- pre-commercial accounts must not be treated as expired Free accounts.
CREATE TABLE orna_cloud_retention (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  eligible_until INTEGER,
  lost_at INTEGER,
  expired_at INTEGER CHECK(expired_at IS NULL OR expired_at>=0),
  checked_at INTEGER NOT NULL CHECK(checked_at>=0),
  CHECK((eligible_until IS NOT NULL AND eligible_until>checked_at AND lost_at IS NULL)
    OR (eligible_until IS NULL AND lost_at IS NOT NULL AND lost_at>=0 AND lost_at<=checked_at))
) WITHOUT ROWID;
CREATE INDEX orna_cloud_retention_expiry ON orna_cloud_retention(eligible_until) WHERE eligible_until IS NOT NULL;
CREATE INDEX orna_cloud_retention_lost ON orna_cloud_retention(lost_at) WHERE lost_at IS NOT NULL;
