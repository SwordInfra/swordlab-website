-- Keep a journal of candidate and superseded R2 keys so interrupted writes
-- and account deletion can be collected without listing other users' files.
CREATE TABLE orna_pdf_objects (
  object_key TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  committed INTEGER NOT NULL DEFAULT 0 CHECK(committed IN (0,1))
) WITHOUT ROWID;
CREATE INDEX orna_pdf_objects_owner ON orna_pdf_objects(user_id);
CREATE TABLE orna_pdf_storage (
  user_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE REFERENCES orna_pdf_objects(object_key),
  filename TEXT NOT NULL,
  PRIMARY KEY(user_id,record_key),
  FOREIGN KEY(user_id,record_key) REFERENCES orna_library(user_id,record_key) ON DELETE CASCADE
) WITHOUT ROWID;
