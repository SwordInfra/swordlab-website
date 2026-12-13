-- One short-lived attempt per owner/provider; a new start supersedes an old callback.
CREATE TABLE orna_storage_oauth_attempts (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('google_drive','dropbox')),
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  state_hash TEXT NOT NULL UNIQUE,
  verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0 CHECK(consumed IN (0,1)),
  PRIMARY KEY(user_id,provider)
) WITHOUT ROWID;
CREATE TABLE orna_storage_connections (
  connection_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('google_drive','dropbox')),
  external_account_id TEXT NOT NULL,
  display_identity TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('connected','disconnected')),
  encrypted_refresh_token TEXT,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
  UNIQUE(user_id,provider,external_account_id),
  CHECK((status='connected' AND encrypted_refresh_token IS NOT NULL) OR (status='disconnected' AND encrypted_refresh_token IS NULL))
) WITHOUT ROWID;
CREATE UNIQUE INDEX orna_storage_one_active_connection ON orna_storage_connections(user_id,provider) WHERE status='connected';
