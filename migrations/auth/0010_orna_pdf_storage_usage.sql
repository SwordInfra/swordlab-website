-- Account-level logical storage usage, excluding uncommitted uploads and GC.
ALTER TABLE user ADD COLUMN orna_storage_bytes INTEGER NOT NULL DEFAULT 0 CHECK(orna_storage_bytes>=0);
ALTER TABLE orna_pdf_storage ADD COLUMN size_bytes INTEGER CHECK(size_bytes IS NULL OR size_bytes>=0);
ALTER TABLE orna_pdf_objects ADD COLUMN size_bytes INTEGER CHECK(size_bytes IS NULL OR size_bytes>=0);

-- Pointer CAS and journal commit occur in one D1 batch. Keep triggers off
-- pointer INSERT/object_key UPDATE so the old Worker's meta.changes=1
-- remains valid while this migration is deployed ahead of the new Worker.
CREATE TRIGGER orna_storage_usage_publish AFTER UPDATE OF committed ON orna_pdf_objects
WHEN OLD.committed=0 AND NEW.committed=1
BEGIN
  UPDATE orna_pdf_storage SET size_bytes=NEW.size_bytes WHERE object_key=NEW.object_key;
END;

CREATE TRIGGER orna_storage_usage_update AFTER UPDATE OF size_bytes ON orna_pdf_storage
BEGIN
  UPDATE user SET orna_storage_bytes=orna_storage_bytes+COALESCE(NEW.size_bytes,0)-COALESCE(OLD.size_bytes,0)
    WHERE id=NEW.user_id;
END;

CREATE TRIGGER orna_storage_usage_delete AFTER DELETE ON orna_pdf_storage
BEGIN
  UPDATE user SET orna_storage_bytes=orna_storage_bytes-COALESCE(OLD.size_bytes,0)
    WHERE id=OLD.user_id;
END;

-- Remove the live pointer atomically with a tombstone. The journal retains
-- the immutable R2 key for asynchronous physical cleanup.
CREATE TRIGGER orna_pdf_storage_tombstone AFTER UPDATE OF payload ON orna_library
WHEN NEW.payload IS NULL
BEGIN
  DELETE FROM orna_pdf_storage WHERE user_id=NEW.user_id AND record_key=NEW.record_key;
END;
