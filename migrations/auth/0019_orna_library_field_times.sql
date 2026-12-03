-- Independent UTC operation times for mutable catalog fields.
-- Historical records have no reliable per-field operation time.
ALTER TABLE orna_library ADD COLUMN field_times TEXT CHECK(field_times IS NULL OR json_valid(field_times));
