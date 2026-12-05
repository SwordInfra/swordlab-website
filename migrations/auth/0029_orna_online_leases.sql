-- Online capacity belongs to authenticated sessions, not physical devices.
-- Existing sessions acquire a lease on the next authenticated request.
ALTER TABLE orna_device_session ADD COLUMN lease_expires_at INTEGER;
ALTER TABLE orna_device_session ADD COLUMN last_active_at INTEGER;
ALTER TABLE orna_device_session ADD COLUMN browser TEXT;
ALTER TABLE orna_device_session ADD COLUMN platform TEXT;
ALTER TABLE orna_device_session ADD COLUMN last_ip TEXT;
CREATE INDEX orna_device_online ON orna_device_session(user_id,lease_expires_at);
