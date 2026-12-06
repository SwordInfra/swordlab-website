-- Only accounts created after this migration are eligible. Existing accounts
-- and previous trials remain unchanged. Verification and entitlement creation
-- are committed in the same SQLite transaction, including registration retries.
CREATE TABLE orna_trial_registrations (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TRIGGER orna_trial_registration_insert AFTER INSERT ON user
WHEN NEW.emailVerified=0
BEGIN
  INSERT INTO orna_trial_registrations(user_id) VALUES (NEW.id);
END;
CREATE TRIGGER orna_trial_registration_verify AFTER UPDATE OF emailVerified ON user
WHEN OLD.emailVerified=0 AND NEW.emailVerified=1
  AND EXISTS (SELECT 1 FROM orna_trial_registrations WHERE user_id=NEW.id)
BEGIN
  -- Observe the preceding retention loss before creating the new entitlement.
  -- A trial must never reopen a dataset whose 60-day deadline already passed.
  UPDATE orna_cloud_retention
    SET expired_at=CASE
      WHEN lost_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)-5184000000 THEN lost_at+5184000000
      WHEN eligible_until<=CAST(unixepoch('subsec')*1000 AS INTEGER)-5184000000
        AND NOT EXISTS (SELECT 1 FROM orna_admin_grants WHERE user_id=NEW.id
          AND started_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)
          AND ends_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
        THEN eligible_until+5184000000
      ELSE expired_at END
    WHERE user_id=NEW.id AND expired_at IS NULL
      AND checked_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)
      AND NOT EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=NEW.id)
      AND NOT EXISTS (SELECT 1 FROM orna_trials WHERE user_id=NEW.id);
  INSERT INTO orna_trials(user_id,started_at,ends_at)
    SELECT NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER)+604800000
    WHERE NOT EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=NEW.id)
    ON CONFLICT(user_id) DO NOTHING;
  INSERT INTO orna_cloud_retention(user_id,eligible_until,lost_at,expired_at,checked_at)
    SELECT NEW.id,MAX(t.ends_at,COALESCE(g.ends_at,t.ends_at)),NULL,NULL,t.started_at
    FROM orna_trials t LEFT JOIN orna_admin_grants g ON g.user_id=t.user_id
      AND g.started_at<=t.started_at AND g.ends_at>t.started_at
    WHERE t.user_id=NEW.id AND t.started_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
    ON CONFLICT(user_id) DO UPDATE SET eligible_until=excluded.eligible_until,
      lost_at=NULL,checked_at=excluded.checked_at
      WHERE orna_cloud_retention.checked_at<=excluded.checked_at;
  DELETE FROM orna_trial_registrations WHERE user_id=NEW.id;
END;
