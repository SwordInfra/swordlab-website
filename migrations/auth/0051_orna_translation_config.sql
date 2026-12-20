-- One user-owned AI credential, encrypted with a dedicated versioned keyring.
CREATE TABLE orna_translation_config (
  user_id TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
  encrypted_config TEXT NOT NULL
) WITHOUT ROWID;
