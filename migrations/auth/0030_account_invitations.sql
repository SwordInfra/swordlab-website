-- Single-email, single-use invitation; only the SHA-256 code digest is stored.
-- Existing users, sessions and entitlements are untouched.
CREATE TABLE account_invitations (
  id TEXT PRIMARY KEY NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  created_by TEXT NOT NULL,
  claimed_email TEXT,
  claimed_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  CHECK((claimed_email IS NULL)=(claimed_at IS NULL)),
  CHECK((revoked_at IS NULL)=(revoked_by IS NULL))
) WITHOUT ROWID;
CREATE INDEX account_invitations_created ON account_invitations(created_at DESC,id DESC);
