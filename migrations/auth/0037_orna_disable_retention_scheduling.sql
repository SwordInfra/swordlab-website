-- Stop creating retention state on registration. Preserve all existing data and legacy tokens.
DROP TRIGGER IF EXISTS orna_trial_registration_verify;
CREATE TRIGGER orna_trial_registration_verify AFTER UPDATE OF emailVerified ON user
WHEN OLD.emailVerified=0 AND NEW.emailVerified=1
  AND EXISTS (SELECT 1 FROM orna_trial_registrations WHERE user_id=NEW.id)
BEGIN
  INSERT INTO orna_trials(user_id,started_at,ends_at)
    SELECT NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER)+604800000
    WHERE NOT EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=NEW.id)
    ON CONFLICT(user_id) DO NOTHING;
  DELETE FROM orna_trial_registrations WHERE user_id=NEW.id;
END;
