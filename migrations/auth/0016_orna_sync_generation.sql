-- Account-local cloud data generation, independent of preference revisions.
-- Advance only in the same transaction as a confirmed destructive disable.
ALTER TABLE orna_settings ADD COLUMN sync_generation INTEGER NOT NULL DEFAULT 0 CHECK(sync_generation >= 0);
