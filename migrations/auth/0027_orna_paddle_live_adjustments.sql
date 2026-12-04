-- Provider-owned finance records, no customer email, card data, or raw payload.
CREATE TABLE orna_paddle_live_adjustments (
  adjustment_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('refund','credit','credit_reverse','chargeback','chargeback_reverse','chargeback_warning','chargeback_warning_reverse')),
  adjustment_type TEXT NOT NULL CHECK(adjustment_type IN ('full','partial')),
  status TEXT NOT NULL CHECK(status IN ('pending_approval','approved','rejected','reversed')),
  currency_code TEXT NOT NULL CHECK(currency_code='USD'),
  subtotal_cents INTEGER NOT NULL,
  tax_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  transaction_total_cents INTEGER NOT NULL,
  provider_updated_at TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  review_required INTEGER NOT NULL CHECK(review_required IN (0,1))
) WITHOUT ROWID;
CREATE INDEX orna_paddle_live_adjustments_owner ON orna_paddle_live_adjustments(user_id,transaction_id);
CREATE INDEX orna_paddle_live_adjustments_review ON orna_paddle_live_adjustments(review_required,observed_at);
CREATE TABLE orna_paddle_live_adjustment_scan (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  after_id TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO orna_paddle_live_adjustment_scan(singleton) VALUES (1);
-- This queue is a review signal, not an automatic financial or entitlement mutation.
CREATE VIEW orna_paddle_live_adjustment_reviews AS
SELECT user_id,customer_id,subscription_id,transaction_id,
  MAX(transaction_total_cents) AS transaction_total_cents,
  SUM(CASE WHEN status='approved' AND action IN ('refund','credit') THEN MAX(total_cents,0) ELSE 0 END) AS approved_refund_credit_cents,
  MAX(review_required) AS direct_review,
  MAX(observed_at) AS observed_at
FROM orna_paddle_live_adjustments
GROUP BY user_id,customer_id,subscription_id,transaction_id
HAVING MAX(review_required)=1 OR (MAX(transaction_total_cents)>0 AND SUM(CASE WHEN status='approved' AND action IN ('refund','credit') THEN MAX(total_cents,0) ELSE 0 END)>=MAX(transaction_total_cents));
