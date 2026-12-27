-- Independent digest of contiguous source bytes observed by the Worker.
-- The encrypted intermediate state may contain a partial SHA-256 block.
ALTER TABLE orna_external_pdf_uploads ADD COLUMN source_hashed_bytes INTEGER NOT NULL DEFAULT 0 CHECK(source_hashed_bytes BETWEEN 0 AND size_bytes);
ALTER TABLE orna_external_pdf_uploads ADD COLUMN source_hash_state TEXT CHECK(source_hash_state IS NULL OR length(source_hash_state) BETWEEN 1 AND 11000);
ALTER TABLE orna_external_pdf_uploads ADD COLUMN source_checksum TEXT CHECK(source_checksum IS NULL OR (length(source_checksum)=64 AND source_checksum NOT GLOB '*[^0-9a-f]*'));
