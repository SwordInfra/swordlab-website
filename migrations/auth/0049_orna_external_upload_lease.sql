-- Request-scoped lease, never a background task. An expired owner cannot
-- publish a checkpoint; a subsequent foreground request reconciles remotely.
ALTER TABLE orna_external_pdf_uploads ADD COLUMN operation_id TEXT;
ALTER TABLE orna_external_pdf_uploads ADD COLUMN operation_until INTEGER;
