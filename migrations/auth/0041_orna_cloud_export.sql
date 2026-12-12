-- Additive metadata snapshot fence; no source data is copied or removed.
CREATE TABLE orna_export_state (
  user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 9007199254740991),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 5),
  attempt_window INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE TRIGGER orna_export_catalog_insert AFTER INSERT ON orna_library
BEGIN
  INSERT INTO orna_export_state(user_id,revision)
    SELECT NEW.user_id,1 FROM user WHERE id=NEW.user_id
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER orna_export_catalog_update AFTER UPDATE ON orna_library
BEGIN
  INSERT INTO orna_export_state(user_id,revision)
    SELECT NEW.user_id,1 FROM user WHERE id=NEW.user_id
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER orna_export_catalog_delete AFTER DELETE ON orna_library
BEGIN
  INSERT INTO orna_export_state(user_id,revision)
    SELECT OLD.user_id,1 FROM user WHERE id=OLD.user_id
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER orna_export_progress_insert AFTER INSERT ON orna_progress
BEGIN
  INSERT INTO orna_export_state(user_id,revision)
    SELECT NEW.user_id,1 FROM user WHERE id=NEW.user_id
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER orna_export_progress_update AFTER UPDATE ON orna_progress
BEGIN
  INSERT INTO orna_export_state(user_id,revision)
    SELECT NEW.user_id,1 FROM user WHERE id=NEW.user_id
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER orna_export_progress_delete AFTER DELETE ON orna_progress
BEGIN
  INSERT INTO orna_export_state(user_id,revision)
    SELECT OLD.user_id,1 FROM user WHERE id=OLD.user_id
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
