-- External files are user-owned. These tables hold only references and
-- foreground upload checkpoints, never bytes or R2 quota reservations.
CREATE UNIQUE INDEX orna_storage_connection_owner ON orna_storage_connections(user_id,provider,connection_id);

CREATE TABLE orna_external_pdf_folders (
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider='google_drive'),
  connection_id TEXT PRIMARY KEY NOT NULL,
  folder_id TEXT NOT NULL CHECK(length(folder_id) BETWEEN 1 AND 256),
  FOREIGN KEY(user_id,provider,connection_id) REFERENCES orna_storage_connections(user_id,provider,connection_id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE orna_external_pdf_uploads (
  user_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('google_drive','dropbox')),
  connection_id TEXT NOT NULL,
  upload_id TEXT NOT NULL UNIQUE CHECK(length(upload_id)=36),
  target_key TEXT NOT NULL CHECK(length(target_key) BETWEEN 1 AND 1024),
  filename TEXT NOT NULL CHECK(length(filename) BETWEEN 1 AND 255),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 1073741824),
  checksum TEXT NOT NULL CHECK(length(checksum)=64 AND checksum NOT GLOB '*[^0-9a-f]*'),
  pdf_generation TEXT NOT NULL,
  settings_version INTEGER NOT NULL,
  encrypted_session TEXT CHECK(encrypted_session IS NULL OR length(encrypted_session) BETWEEN 1 AND 11000),
  acknowledged_bytes INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged_bytes BETWEEN 0 AND size_bytes),
  checkpoint_version INTEGER NOT NULL DEFAULT 1 CHECK(checkpoint_version>=1),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id,record_key),
  UNIQUE(connection_id,target_key),
  FOREIGN KEY(user_id,record_key) REFERENCES orna_library(user_id,record_key) ON DELETE CASCADE,
  FOREIGN KEY(user_id,provider,connection_id) REFERENCES orna_storage_connections(user_id,provider,connection_id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE orna_external_pdf_locations (
  user_id TEXT NOT NULL,
  record_key TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('google_drive','dropbox')),
  connection_id TEXT NOT NULL,
  object_id TEXT NOT NULL CHECK(length(object_id) BETWEEN 1 AND 1024),
  object_version TEXT NOT NULL CHECK(length(object_version) BETWEEN 1 AND 256),
  filename TEXT NOT NULL CHECK(length(filename) BETWEEN 1 AND 255),
  size_bytes INTEGER NOT NULL CHECK(size_bytes BETWEEN 1 AND 1073741824),
  checksum TEXT NOT NULL CHECK(length(checksum)=64 AND checksum NOT GLOB '*[^0-9a-f]*'),
  upload_id TEXT NOT NULL UNIQUE CHECK(length(upload_id)=36),
  PRIMARY KEY(user_id,record_key),
  UNIQUE(connection_id,object_id),
  FOREIGN KEY(user_id,record_key) REFERENCES orna_library(user_id,record_key) ON DELETE CASCADE,
  FOREIGN KEY(user_id,provider,connection_id) REFERENCES orna_storage_connections(user_id,provider,connection_id) ON DELETE CASCADE
) WITHOUT ROWID;

-- Both directions are guarded: even an older Worker cannot create a second
-- authoritative pointer. A future explicit migration must swap in one batch.
CREATE TRIGGER orna_external_location_insert BEFORE INSERT ON orna_external_pdf_locations
WHEN EXISTS(SELECT 1 FROM orna_pdf_storage WHERE user_id=NEW.user_id AND record_key=NEW.record_key)
BEGIN
  SELECT RAISE(ABORT,'pdf_location_conflict');
END;
CREATE TRIGGER orna_external_location_update BEFORE UPDATE OF user_id,record_key ON orna_external_pdf_locations
WHEN EXISTS(SELECT 1 FROM orna_pdf_storage WHERE user_id=NEW.user_id AND record_key=NEW.record_key)
BEGIN
  SELECT RAISE(ABORT,'pdf_location_conflict');
END;
CREATE TRIGGER orna_r2_location_insert BEFORE INSERT ON orna_pdf_storage
WHEN EXISTS(SELECT 1 FROM orna_external_pdf_locations WHERE user_id=NEW.user_id AND record_key=NEW.record_key)
BEGIN
  SELECT RAISE(ABORT,'pdf_location_conflict');
END;
CREATE TRIGGER orna_r2_location_update BEFORE UPDATE OF user_id,record_key ON orna_pdf_storage
WHEN EXISTS(SELECT 1 FROM orna_external_pdf_locations WHERE user_id=NEW.user_id AND record_key=NEW.record_key)
BEGIN
  SELECT RAISE(ABORT,'pdf_location_conflict');
END;
CREATE TRIGGER orna_external_pdf_tombstone AFTER UPDATE OF payload ON orna_library
WHEN NEW.payload IS NULL
BEGIN
  DELETE FROM orna_external_pdf_locations WHERE user_id=NEW.user_id AND record_key=NEW.record_key;
  DELETE FROM orna_external_pdf_uploads WHERE user_id=NEW.user_id AND record_key=NEW.record_key;
END;

DROP VIEW orna_pdf_locations;
CREATE VIEW orna_pdf_locations AS
  SELECT user_id,record_key,'orna_cloud' AS provider,NULL AS connection_id,object_key AS object_id,filename,size_bytes
  FROM orna_pdf_storage
  UNION ALL
  SELECT user_id,record_key,provider,connection_id,object_id,filename,size_bytes
  FROM orna_external_pdf_locations;
