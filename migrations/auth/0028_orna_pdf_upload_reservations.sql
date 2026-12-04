-- Only PDF originals count toward commercial storage limits.
-- Retain the existing physical usage counter (PDFs plus thumbnails) for Admin.
ALTER TABLE orna_pdf_objects ADD COLUMN upload_closed INTEGER NOT NULL DEFAULT 0 CHECK(upload_closed IN (0,1));

CREATE TABLE orna_pdf_upload_parts (
  object_key TEXT NOT NULL REFERENCES orna_pdf_objects(object_key) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK(part_number BETWEEN 0 AND 128),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 33554432),
  PRIMARY KEY(object_key,part_number)
) WITHOUT ROWID;
