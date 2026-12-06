import {getTrialStatus,TRIAL_DURATION_MS} from '../src/products/orna/billing.mjs';
import {retentionStatement} from '../src/products/orna/cloud-retention.mjs';

// Seed historical trials without invoking a production activation route.
export async function activateTrial(db,userId,now=Date.now()){
  await db.batch([
    retentionStatement(db,userId,now),
    db.prepare(`INSERT INTO orna_trials(user_id,started_at,ends_at)
      SELECT id,?,? FROM user WHERE id=? AND emailVerified=1
      AND NOT EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=user.id)
      ON CONFLICT(user_id) DO NOTHING`).bind(now,now+TRIAL_DURATION_MS,userId),
    retentionStatement(db,userId,now)
  ]);
  return getTrialStatus(db,userId,now);
}
