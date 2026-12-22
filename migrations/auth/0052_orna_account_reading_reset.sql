-- NULL identifies a legacy cloud-only operation. Never turn a prior cloud
-- deletion into an instruction to erase local data, even on reauthorization.
ALTER TABLE orna_cloud_reset ADD COLUMN cleared_at INTEGER
  CHECK(cleared_at IS NULL OR cleared_at BETWEEN 0 AND 9007199254740991);

-- Check once per D1 transaction, including after a slow body or R2 upload.
-- No persistent guard rows, per-record checks or extra network round trips.
CREATE VIEW orna_reading_write_guard AS
  SELECT user_id,reset_version FROM orna_cloud_reset WHERE 0;

CREATE TRIGGER orna_check_reading_write INSTEAD OF INSERT ON orna_reading_write_guard
BEGIN
  SELECT CASE
    WHEN clearing=1 THEN RAISE(ABORT,'clear_in_progress')
    WHEN cleared_at IS NOT NULL AND reset_version IS NOT NEW.reset_version THEN RAISE(ABORT,'reading_reset_required')
  END FROM orna_cloud_reset WHERE user_id=NEW.user_id;
END;
