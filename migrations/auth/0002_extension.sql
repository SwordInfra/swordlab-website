-- Product client credentials are scoped to the WebLibrary client and to an existing web session.
CREATE TABLE extension_code (
  code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX extension_code_expiry ON extension_code(expires_at);
CREATE TABLE extension_session (
  token_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX extension_session_expiry ON extension_session(expires_at);
