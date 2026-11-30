-- Explicit per-user opt-in. Existing accounts remain opted out.
ALTER TABLE orna_settings ADD COLUMN sync_local_pdfs INTEGER NOT NULL DEFAULT 0 CHECK(sync_local_pdfs IN (0,1));
ALTER TABLE orna_settings ADD COLUMN store_online_pdfs INTEGER NOT NULL DEFAULT 0 CHECK(store_online_pdfs IN (0,1));
