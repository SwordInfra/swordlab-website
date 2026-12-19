-- Account-level materialized periods; no document or device identifier.
CREATE TABLE orna_reading_summary (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  read_seconds INTEGER NOT NULL CHECK(read_seconds BETWEEN 1 AND 9007199254740991),
  active_days INTEGER NOT NULL CHECK(active_days BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY(user_id,period)
) WITHOUT ROWID;

-- A durable receipt is necessary to distinguish a lost response from a new
-- contribution. Kept independently of the four-field business table.
CREATE TABLE orna_reading_activity_receipt (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  mutation_id TEXT NOT NULL,
  PRIMARY KEY(user_id,mutation_id)
) WITHOUT ROWID;
