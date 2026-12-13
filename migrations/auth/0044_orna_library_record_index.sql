-- Count live reading records without decoding category/tombstone payloads.
-- The expression supports both total and per-source counts, and SQLite
-- maintains it atomically with existing catalog writes and deletes.
CREATE INDEX orna_library_live_records ON orna_library(user_id,json_extract(payload,'$.kind'),json_extract(payload,'$.source'))
WHERE json_extract(payload,'$.kind')='record';
