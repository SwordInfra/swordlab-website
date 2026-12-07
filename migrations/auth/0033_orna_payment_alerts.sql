-- Internal aggregate monitor only. No financial or entitlement state is changed.
CREATE TABLE orna_payment_alert_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  last_check_at INTEGER NOT NULL DEFAULT 0,
  failure_streak INTEGER NOT NULL DEFAULT 0,
  last_alert_at INTEGER NOT NULL DEFAULT 0,
  last_alert_key TEXT NOT NULL DEFAULT ''
);
INSERT INTO orna_payment_alert_state(singleton) VALUES (1);
