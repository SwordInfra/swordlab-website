-- Each explicitly opened replacement cloud library has a new epoch.
-- Existing datasets use the original (NULL) epoch. Retired data remains
-- in D1 and R2; this migration itself neither moves nor deletes any data.
ALTER TABLE orna_cloud_retention ADD COLUMN dataset_epoch TEXT;

CREATE TABLE orna_expired_cloud_datasets (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  replacement_epoch TEXT NOT NULL,
  previous_epoch TEXT,
  expired_at INTEGER NOT NULL,
  archived_at INTEGER NOT NULL,
  storage_bytes INTEGER NOT NULL CHECK(storage_bytes>=0),
  PRIMARY KEY(user_id,replacement_epoch)
) WITHOUT ROWID;

-- Inaccessible snapshots of all previously active rows, including immutable
-- R2 object references. No normal cloud API enumerates this archive.
CREATE TABLE orna_expired_cloud_rows (
  user_id TEXT NOT NULL,
  replacement_epoch TEXT NOT NULL,
  kind TEXT NOT NULL,
  row_key TEXT NOT NULL,
  data TEXT NOT NULL CHECK(json_valid(data)),
  PRIMARY KEY(user_id,replacement_epoch,kind,row_key),
  FOREIGN KEY(user_id,replacement_epoch)
    REFERENCES orna_expired_cloud_datasets(user_id,replacement_epoch) ON DELETE CASCADE
) WITHOUT ROWID;
