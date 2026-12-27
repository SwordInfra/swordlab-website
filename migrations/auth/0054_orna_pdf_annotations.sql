-- One bounded, optional highlight document per catalog row, outside payload.
ALTER TABLE orna_library ADD COLUMN annotations TEXT CHECK (
  annotations IS NULL OR (
    length(CAST(annotations AS BLOB)) <= 32768 AND json_valid(annotations)
    AND json_type(annotations, '$.items') IS 'array'
    AND json_array_length(annotations, '$.items') <= 100
  )
);

-- Keep only the normal catalog tombstone; a later re-add starts empty.
CREATE TRIGGER orna_annotations_tombstone AFTER UPDATE OF payload ON orna_library
WHEN NEW.payload IS NULL AND NEW.annotations IS NOT NULL
BEGIN
  UPDATE orna_library SET annotations=NULL WHERE user_id=NEW.user_id AND record_key=NEW.record_key;
END;

-- Metadata exports omit annotations; only the existing catalog fields can
-- invalidate an in-flight export. Do not bump an account cursor per stroke.
DROP TRIGGER orna_export_catalog_update;
CREATE TRIGGER orna_export_catalog_update AFTER UPDATE OF
  user_id,record_key,payload,revision,sequence,mutation_id,updated_at,pdf_generation,field_times
ON orna_library
BEGIN
  INSERT INTO orna_export_state(user_id,revision)
    SELECT NEW.user_id,1 FROM user WHERE id=NEW.user_id
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1;
END;
