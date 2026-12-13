-- Account-level Reader preference, independent of the Cloud Sync version/reset.
CREATE TABLE orna_reader_preferences (
  user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  updated_at INTEGER NOT NULL CHECK(updated_at >= 0)
) WITHOUT ROWID;
