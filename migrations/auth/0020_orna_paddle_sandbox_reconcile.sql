-- Bounded, sandbox-only subscription reconciliation scheduling.
ALTER TABLE orna_paddle_sandbox_checkout ADD COLUMN reconcile_after_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX orna_paddle_sandbox_reconcile_due
  ON orna_paddle_sandbox_checkout(reconcile_after_at,user_id)
  WHERE subscription_id IS NOT NULL AND status IN ('active','past_due','paused','trialing');
