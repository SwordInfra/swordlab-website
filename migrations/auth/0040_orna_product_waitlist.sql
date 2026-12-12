-- Staged Orna-only admission. Preserve legacy application history; old
-- account-registration links are not product activation credentials.
CREATE TABLE orna_waitlist (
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
  consumed_at INTEGER,
  consumed_by TEXT REFERENCES user(id) ON DELETE SET NULL
) WITHOUT ROWID;
CREATE INDEX orna_waitlist_requested ON orna_waitlist(requested_at DESC,id DESC);
INSERT INTO orna_waitlist(id,email,requested_at,approved_at,approved_by,revoked_at,revoked_by)
  SELECT id,email,requested_at,CASE WHEN revoked_at IS NOT NULL THEN approved_at END,
    CASE WHEN revoked_at IS NOT NULL THEN approved_by END,revoked_at,revoked_by
  FROM account_waitlist;
-- Consumption is part of the same statement as membership and its trial.
-- The activation INSERT must enforce the admission policy in its WHERE.
CREATE TRIGGER orna_membership_consume_waitlist AFTER INSERT ON orna_memberships
WHEN NEW.source='activation'
BEGIN
  UPDATE orna_waitlist SET consumed_at=NEW.activated_at,consumed_by=NEW.user_id,token_hash=NULL
  WHERE email=(SELECT lower(email) FROM user WHERE id=NEW.user_id) AND consumed_at IS NULL;
END;
