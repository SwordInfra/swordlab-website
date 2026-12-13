-- Short request-scoped lease serializes refresh/revoke across Worker isolates.
ALTER TABLE orna_storage_connections ADD COLUMN operation_id TEXT;
ALTER TABLE orna_storage_connections ADD COLUMN operation_until INTEGER;
-- A Google grant is project-wide. Never let two Orna owners share an
-- active external identity whose revocation can invalidate the other.
CREATE UNIQUE INDEX orna_storage_external_identity_active ON orna_storage_connections(provider,external_account_id) WHERE status='connected';
