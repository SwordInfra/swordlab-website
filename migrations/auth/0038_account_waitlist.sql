-- Additive foundation. Existing invitations and accounts are untouched.
CREATE TABLE account_waitlist (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  requested_at INTEGER NOT NULL,
  approved_at INTEGER,
  approved_by TEXT,
  token_hash TEXT UNIQUE,
  expires_at INTEGER,
  delivery TEXT NOT NULL DEFAULT 'none' CHECK(delivery IN ('none','sending','sent','failed')),
  send_started_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  claim_id TEXT,
  claim_until INTEGER
) WITHOUT ROWID;
CREATE INDEX account_waitlist_requested ON account_waitlist(requested_at DESC,id DESC);
CREATE TABLE account_waitlist_rate (
  key TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX account_waitlist_rate_window ON account_waitlist_rate(window_start);
