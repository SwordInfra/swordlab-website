-- Orna-only product preferences, owned by the authenticated user.
-- Missing row is equivalent to off. No existing user is silently opted in.
CREATE TABLE orna_settings (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  sync_mode TEXT NOT NULL CHECK(sync_mode IN ('off','orna_cloud')),
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
