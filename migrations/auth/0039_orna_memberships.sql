-- Staged foundation. Applying this migration alone neither backfills
-- memberships nor changes registration/trial behavior.
CREATE TABLE orna_membership_cutover (
  id INTEGER PRIMARY KEY CHECK(id=1),
  cutover_at INTEGER NOT NULL CHECK(typeof(cutover_at)='integer' AND cutover_at>=0)
) WITHOUT ROWID;
CREATE TABLE orna_memberships (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  activated_at INTEGER NOT NULL CHECK(typeof(activated_at)='integer' AND activated_at>=0),
  source TEXT NOT NULL CHECK(source IN ('grandfathered','activation'))
) WITHOUT ROWID;
-- The coordinated release inserts the singleton. D1/SQLite serializes this
-- statement (including the trigger) against user insertion and verification.
CREATE TRIGGER orna_membership_cutover_backfill AFTER INSERT ON orna_membership_cutover
BEGIN
  INSERT INTO orna_memberships(user_id,activated_at,source)
    SELECT id,NEW.cutover_at,'grandfathered' FROM user;
END;
CREATE TRIGGER orna_membership_cutover_immutable_update BEFORE UPDATE ON orna_membership_cutover
BEGIN
  SELECT RAISE(ABORT,'membership cutover is immutable');
END;
CREATE TRIGGER orna_membership_cutover_immutable_delete BEFORE DELETE ON orna_membership_cutover
BEGIN
  SELECT RAISE(ABORT,'membership cutover is immutable');
END;
CREATE TRIGGER orna_membership_immutable BEFORE UPDATE ON orna_memberships
BEGIN
  SELECT RAISE(ABORT,'membership is immutable');
END;
CREATE TRIGGER orna_membership_activation_guard BEFORE INSERT ON orna_memberships
WHEN NEW.source='activation' AND (
  NOT EXISTS (SELECT 1 FROM orna_membership_cutover WHERE id=1 AND cutover_at<=NEW.activated_at)
  OR NOT EXISTS (SELECT 1 FROM user WHERE id=NEW.user_id AND emailVerified=1)
)
BEGIN
  SELECT RAISE(ABORT,'verified account and membership cutover required');
END;
-- Membership insertion and first trial are one atomic SQLite statement.
-- Grandfathering must never create new trial rows.
CREATE TRIGGER orna_membership_activation_trial AFTER INSERT ON orna_memberships
WHEN NEW.source='activation'
BEGIN
  INSERT INTO orna_trials(user_id,started_at,ends_at)
    SELECT NEW.user_id,NEW.activated_at,NEW.activated_at+604800000
    WHERE NOT EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=NEW.user_id)
    ON CONFLICT(user_id) DO NOTHING;
END;
-- Keep legacy pending registrations intact. Only pre-cutover account
-- insertions may create the legacy trial eligibility row. The existing
-- verification trigger (0037) finishes those pending trials exactly once.
DROP TRIGGER IF EXISTS orna_trial_registration_insert;
CREATE TRIGGER orna_trial_registration_insert AFTER INSERT ON user
WHEN NEW.emailVerified=0 AND NOT EXISTS (SELECT 1 FROM orna_membership_cutover WHERE id=1)
BEGIN
  INSERT INTO orna_trial_registrations(user_id) VALUES (NEW.id);
END;
