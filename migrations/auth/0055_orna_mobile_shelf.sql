-- A new scope starts at zero even for existing catalogs. The first snapshot
-- in this scope establishes the baseline, so no row backfill is necessary.
ALTER TABLE orna_library_state ADD COLUMN shelf_revision INTEGER NOT NULL DEFAULT 0
  CHECK(shelf_revision BETWEEN 0 AND 9007199254740991);

-- Count committed rows, never a sequence reservation for a failed CAS.
-- Metadata and R2 pointer publication already advance the catalog sequence.
-- Annotation-only writes do not change the mobile catalog.
CREATE TRIGGER orna_shelf_catalog_insert AFTER INSERT ON orna_library
BEGIN
  UPDATE orna_library_state SET shelf_revision=shelf_revision+1 WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER orna_shelf_catalog_update AFTER UPDATE OF payload,sequence ON orna_library
BEGIN
  UPDATE orna_library_state SET shelf_revision=shelf_revision+1 WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER orna_shelf_catalog_delete AFTER DELETE ON orna_library
BEGIN
  UPDATE orna_library_state SET shelf_revision=shelf_revision+1 WHERE user_id=OLD.user_id;
END;

-- All clients share these positions. Progress may predate catalog consent,
-- in which case there is no shelf checkpoint to invalidate.
CREATE TRIGGER orna_shelf_progress_insert AFTER INSERT ON orna_progress
BEGIN
  UPDATE orna_library_state SET shelf_revision=shelf_revision+1 WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER orna_shelf_progress_update AFTER UPDATE ON orna_progress
BEGIN
  UPDATE orna_library_state SET shelf_revision=shelf_revision+1 WHERE user_id=NEW.user_id;
END;
CREATE TRIGGER orna_shelf_progress_delete AFTER DELETE ON orna_progress
BEGIN
  UPDATE orna_library_state SET shelf_revision=shelf_revision+1 WHERE user_id=OLD.user_id;
END;
