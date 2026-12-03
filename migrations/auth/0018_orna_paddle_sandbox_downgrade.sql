-- Preserve the paid Pro entitlement until the original billing boundary
-- while Paddle's recurring items already point at Plus.
ALTER TABLE orna_paddle_sandbox_checkout ADD COLUMN downgrade_effective_at INTEGER;
