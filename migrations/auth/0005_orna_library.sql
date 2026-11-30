-- Account-owned metadata catalog. Existing progress rows are not changed.
-- Consent is explicit because library metadata exceeds progress-only scope.
CREATE TABLE orna_library_state (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  consent_version INTEGER NOT NULL CHECK(consent_version=1),
  consented_at INTEGER NOT NULL,
  sequence INTEGER NOT NULL DEFAULT 0 CHECK(sequence BETWEEN 0 AND 9007199254740991)
) WITHOUT ROWID;

-- A row represents a record or category; NULL payload is a tombstone.
-- Retain tombstones so stale offline clients cannot silently recreate deletions.
CREATE TABLE orna_library (
  user_id TEXT NOT NULL REFERENCES orna_library_state(user_id) ON DELETE CASCADE,
  record_key TEXT NOT NULL CHECK(length(record_key)=43),
  payload TEXT CHECK(payload IS NULL OR json_valid(payload) AND length(CAST(payload AS BLOB))<=8192),
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
  sequence INTEGER NOT NULL CHECK(sequence BETWEEN 1 AND 9007199254740991),
  mutation_id TEXT NOT NULL CHECK(length(mutation_id)=36),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,record_key),
  UNIQUE(user_id,sequence)
) WITHOUT ROWID;
