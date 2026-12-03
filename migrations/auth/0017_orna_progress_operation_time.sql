-- UTC milliseconds of the reading action, distinct from server receipt time.
-- Existing rows have no reliable reading-action timestamp.
ALTER TABLE orna_progress ADD COLUMN operation_at INTEGER CHECK(operation_at IS NULL OR operation_at > 0);
