-- Sync safety state only. No task, progress counters, deletion cursor or schedule.
-- Additive and inert until an explicitly authorized clear is started.
CREATE TABLE orna_cloud_reset (
  user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  reset_version INTEGER NOT NULL CHECK(reset_version BETWEEN 1 AND 9007199254740991),
  clearing INTEGER NOT NULL CHECK(clearing IN (0,1))
) WITHOUT ROWID;

CREATE TRIGGER orna_clear_block_enable_insert BEFORE INSERT ON orna_settings
WHEN NEW.sync_mode='orna_cloud' AND EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=NEW.user_id AND clearing=1)
BEGIN
  SELECT RAISE(ABORT,'clear_in_progress');
END;
CREATE TRIGGER orna_clear_block_enable_update BEFORE UPDATE ON orna_settings
WHEN NEW.sync_mode='orna_cloud' AND EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=NEW.user_id AND clearing=1)
BEGIN
  SELECT RAISE(ABORT,'clear_in_progress');
END;

CREATE INDEX orna_pdf_pending_upload_owner ON orna_pdf_objects(user_id,object_key)
WHERE committed=0 AND upload_closed=0;
