-- Pending billing observations protect data against stale retention cleanup.
-- Index only unresolved events; this migration does not change stored data.
CREATE INDEX orna_paddle_live_events_pending_resource
  ON orna_paddle_live_events(resource_id) WHERE processed_at IS NULL;
