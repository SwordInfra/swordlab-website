-- Provider-neutral identity and event receipt storage. No data is backfilled.
-- Customer and subscription IDs are linked only by trusted server-side code.
CREATE TABLE orna_payment_identities (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0 CHECK(typeof(generation)='integer' AND generation BETWEEN 0 AND 9007199254740991),
  pending_event_id TEXT,
  UNIQUE(provider,customer_id),
  UNIQUE(provider,subscription_id)
) WITHOUT ROWID;
-- Receipts contain only provider event IDs, not event bodies or customer data.
-- Retention/erasure requirements must be finalized before live payment rollout.
CREATE TABLE orna_payment_receipts (
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  processed_at INTEGER NOT NULL CHECK(typeof(processed_at)='integer' AND processed_at>=0),
  PRIMARY KEY(provider,event_id)
) WITHOUT ROWID;
