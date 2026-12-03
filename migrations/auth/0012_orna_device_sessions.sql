-- Independent Orna device sessions; raw credentials are never stored in D1.
CREATE TABLE orna_device_session (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  refresh_hash TEXT NOT NULL UNIQUE,
  access_hash TEXT NOT NULL UNIQUE,
  access_expires_at INTEGER NOT NULL,
  previous_refresh_hash TEXT UNIQUE,
  previous_access_hash TEXT UNIQUE,
  previous_access_expires_at INTEGER,
  legacy_hash TEXT UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX orna_device_session_user ON orna_device_session(user_id);
-- Password changes and resets revoke all device credentials atomically with the
-- password update, independent of Better Auth's web-session deletion timing.
CREATE TRIGGER orna_device_password_changed AFTER UPDATE OF password ON account WHEN OLD.password IS NOT NEW.password BEGIN DELETE FROM orna_device_session WHERE user_id=NEW.userId; DELETE FROM extension_session WHERE session_id IN (SELECT id FROM session WHERE userId=NEW.userId); END;
CREATE TRIGGER orna_device_email_unverified AFTER UPDATE OF emailVerified ON user WHEN NEW.emailVerified=0 BEGIN DELETE FROM orna_device_session WHERE user_id=NEW.id; END;
