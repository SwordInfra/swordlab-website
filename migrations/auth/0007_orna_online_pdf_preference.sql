ALTER TABLE orna_settings ADD COLUMN online_pdf_preference TEXT NOT NULL DEFAULT 'source' CHECK(online_pdf_preference IN ('source','cloud'));
