-- Independent preference for future uploads; existing R2 objects keep their
-- original location even after the default changes. The API only enables
-- implemented and authorized providers.
ALTER TABLE orna_settings ADD COLUMN pdf_storage_provider TEXT NOT NULL DEFAULT 'orna_cloud'
  CHECK(pdf_storage_provider IN ('orna_cloud','google_drive','dropbox'));

-- Read-only locator projection. The R2 journal and quota triggers remain
-- unchanged. Future external locators must bind to the account connection
-- and must never be passed to the R2 collector.
CREATE VIEW orna_pdf_locations AS
  SELECT user_id,record_key,'orna_cloud' AS provider,NULL AS connection_id,
    object_key AS object_id,filename,size_bytes
  FROM orna_pdf_storage;
