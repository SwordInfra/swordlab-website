-- No historical dataset or archive may be discarded by this migration.
-- Apply only after the retention-independent Worker is deployed.
CREATE TABLE orna_retention_retirement_guard (
  safe INTEGER NOT NULL CHECK(safe=1)
);
INSERT INTO orna_retention_retirement_guard(safe)
SELECT CASE WHEN
  NOT EXISTS (SELECT 1 FROM orna_cloud_retention
    WHERE dataset_epoch IS NOT NULL OR records_delete_at IS NOT NULL
      OR lost_at IS NOT NULL OR expired_at IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM orna_expired_cloud_datasets)
  AND NOT EXISTS (SELECT 1 FROM orna_expired_cloud_rows)
THEN 1 ELSE 0 END;
DROP TABLE orna_expired_cloud_rows;
DROP TABLE orna_expired_cloud_datasets;
DROP TABLE orna_cloud_retention;
DROP TABLE orna_retention_retirement_guard;
