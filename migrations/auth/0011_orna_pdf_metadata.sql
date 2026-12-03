-- Private thumbnail journal; immutable keys cannot be resurrected after GC.
CREATE TABLE orna_cover_objects (
  object_key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  committed INTEGER NOT NULL DEFAULT 0 CHECK(committed IN (0,1))
) WITHOUT ROWID;
CREATE INDEX orna_cover_objects_owner ON orna_cover_objects(user_id);
CREATE TABLE orna_pdf_metadata (
  user_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  page_count INTEGER CHECK(page_count BETWEEN 1 AND 10000000),
  cover_key TEXT UNIQUE REFERENCES orna_cover_objects(object_key),
  cover_size INTEGER NOT NULL DEFAULT 0 CHECK(cover_size>=0),
  PRIMARY KEY(user_id,record_key),
  FOREIGN KEY(user_id,record_key) REFERENCES orna_library(user_id,record_key) ON DELETE CASCADE
) WITHOUT ROWID;
-- Metadata changes advance enumeration, never catalog CAS revision.
CREATE TRIGGER orna_pdf_metadata_insert AFTER INSERT ON orna_pdf_metadata
BEGIN
  UPDATE orna_library_state SET sequence=sequence+1 WHERE user_id=NEW.user_id;
  UPDATE orna_library SET sequence=(SELECT sequence FROM orna_library_state WHERE user_id=NEW.user_id)
    WHERE user_id=NEW.user_id AND record_key=NEW.record_key;
  UPDATE user SET orna_storage_bytes=orna_storage_bytes+NEW.cover_size WHERE id=NEW.user_id;
END;
CREATE TRIGGER orna_pdf_metadata_update AFTER UPDATE ON orna_pdf_metadata
BEGIN
  UPDATE orna_library_state SET sequence=sequence+1 WHERE user_id=NEW.user_id;
  UPDATE orna_library SET sequence=(SELECT sequence FROM orna_library_state WHERE user_id=NEW.user_id)
    WHERE user_id=NEW.user_id AND record_key=NEW.record_key;
  UPDATE user SET orna_storage_bytes=orna_storage_bytes+NEW.cover_size-OLD.cover_size WHERE id=NEW.user_id;
END;
CREATE TRIGGER orna_pdf_metadata_delete AFTER DELETE ON orna_pdf_metadata
BEGIN
  UPDATE user SET orna_storage_bytes=orna_storage_bytes-OLD.cover_size WHERE id=OLD.user_id;
END;
CREATE TRIGGER orna_pdf_metadata_tombstone AFTER UPDATE OF payload ON orna_library
WHEN NEW.payload IS NULL
BEGIN
  DELETE FROM orna_pdf_metadata WHERE user_id=NEW.user_id AND record_key=NEW.record_key;
END;
