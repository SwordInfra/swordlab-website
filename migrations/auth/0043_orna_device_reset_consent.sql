-- Existing sessions require fresh consent only after an explicit clear.
ALTER TABLE orna_device_session ADD COLUMN cloud_reset_version INTEGER NOT NULL DEFAULT 0
  CHECK(cloud_reset_version BETWEEN 0 AND 9007199254740991);
