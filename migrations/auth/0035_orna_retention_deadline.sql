-- Expand first: the deployed Worker can still use the old schema while
-- migration and rollout take place. No cloud records/objects are changed.
ALTER TABLE orna_cloud_retention ADD COLUMN records_delete_at INTEGER
  CHECK(records_delete_at IS NULL OR records_delete_at>=0);
UPDATE orna_cloud_retention SET records_delete_at=lost_at+5184000000
  WHERE lost_at IS NOT NULL;
CREATE INDEX orna_cloud_retention_due ON orna_cloud_retention(records_delete_at,user_id)
  WHERE records_delete_at IS NOT NULL;
