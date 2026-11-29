-- Product-scoped progress only; account deletion cascades in the same D1.
CREATE TABLE orna_progress (
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  record_key TEXT NOT NULL CHECK(length(record_key)=43),
  page INTEGER NOT NULL CHECK(page BETWEEN 1 AND 10000000),
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  device_id TEXT NOT NULL CHECK(length(device_id)=36),
  mutation_id TEXT NOT NULL CHECK(length(mutation_id)=36),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, record_key)
) WITHOUT ROWID;
