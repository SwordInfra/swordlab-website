// Production entitlement journal. This phase never deletes cloud data and
// never infers a downgrade from a missing subscription or a Sync Off toggle.
export const CLOUD_RETENTION_MS=60*86400000;
const validTime=now=>Number.isSafeInteger(now)&&now>=0;

// The eligible interval is the union of currently active paid/trial/admin grants,
// exactly matching resolveEntitlements' Cloud Sync capability. Overlapping
// grants keep access until the last one ends.
const grants=`SELECT user_id,period_end_at AS ends_at FROM orna_subscriptions
  WHERE status='active' AND period_start_at<=? AND period_end_at>?
  UNION ALL SELECT user_id,ends_at FROM orna_trials WHERE started_at<=? AND ends_at>?
  UNION ALL SELECT user_id,ends_at FROM orna_admin_grants WHERE started_at<=? AND ends_at>?`;

// Run in the same D1 transaction as production entitlement changes, before
// and after a subscription replacement. Preserve the first continuous loss
// timestamp, even when the payment provider repeats inactive snapshots.
export function retentionStatement(db,userId,now){
  if(!validTime(now))throw Error('invalid_server_time');
  return db.prepare(`WITH grants AS (${grants}),
    eligible AS (SELECT MAX(ends_at) AS until_at FROM grants WHERE user_id=?)
    INSERT INTO orna_cloud_retention(user_id,eligible_until,lost_at,expired_at,checked_at)
    SELECT ?,e.until_at,CASE WHEN e.until_at IS NOT NULL THEN NULL
      ELSE COALESCE(r.lost_at,MIN(r.eligible_until,?)) END,
      COALESCE(r.expired_at,CASE
        WHEN r.lost_at<=?- ${CLOUD_RETENTION_MS} THEN r.lost_at+${CLOUD_RETENTION_MS}
        WHEN e.until_at IS NULL AND r.eligible_until<=?- ${CLOUD_RETENTION_MS} THEN r.eligible_until+${CLOUD_RETENTION_MS}
      END),?
    FROM eligible e LEFT JOIN orna_cloud_retention r ON r.user_id=?
    WHERE (e.until_at IS NOT NULL OR r.user_id IS NOT NULL)
      AND (r.checked_at IS NULL OR r.checked_at<=?)
    ON CONFLICT(user_id) DO UPDATE SET eligible_until=excluded.eligible_until,
      lost_at=excluded.lost_at,expired_at=excluded.expired_at,checked_at=excluded.checked_at
    WHERE excluded.checked_at>=orna_cloud_retention.checked_at`)
    .bind(now,now,now,now,now,now,userId,userId,now,now,now,now,userId,now);
}

// Hourly cron catches natural expiry and seeds existing active grants.
// Only accounts with an observed entitlement enter the journal. Pre-launch
// legacy users require a separately approved commercial transition policy.
// Recheck eligibility in the transactional statements, not a stale scan.
export async function reconcileCloudRetention(db,now=Date.now(),limit=100){
  if(!validTime(now)||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('invalid_retention_scan');
  const candidates=await db.prepare(`WITH grants AS (${grants}),
    active AS (SELECT user_id,MAX(ends_at) AS until_at FROM grants GROUP BY user_id)
    SELECT a.user_id FROM active a LEFT JOIN orna_cloud_retention r ON r.user_id=a.user_id
      WHERE r.user_id IS NULL OR r.eligible_until IS NULL OR r.eligible_until<>a.until_at
    UNION SELECT r.user_id FROM orna_cloud_retention r
      LEFT JOIN active a ON a.user_id=r.user_id
      WHERE (r.eligible_until IS NOT NULL AND a.user_id IS NULL)
        OR (r.expired_at IS NULL AND r.lost_at<=?-${CLOUD_RETENTION_MS})
    ORDER BY 1 LIMIT ?`).bind(now,now,now,now,now,now,now,limit).all();
  if(candidates.results.length)await db.batch(candidates.results.map(r=>retentionStatement(db,r.user_id,now)));
  return {checked:candidates.results.length};
}

export function retentionDeadline(row){
  if(row?.lost_at==null)return null;
  if(!validTime(row.lost_at)||!validTime(row.lost_at+CLOUD_RETENTION_MS))throw Error('invalid_retention_state');
  return row.lost_at+CLOUD_RETENTION_MS;
}

// A missing journal is not a proven downgrade, but grants no cloud access.
// Read current grants and the retained dataset lock from one DB snapshot.
// The deadline applies even if the hourly scan has not run yet.
export async function cloudAccess(db,userId,now=Date.now()){
  if(!validTime(now))throw Error('invalid_server_time');
  const row=await db.prepare(`WITH grants AS (${grants}),
    eligible AS (SELECT MAX(ends_at) AS until_at FROM grants WHERE user_id=?)
    SELECT e.until_at,r.user_id,r.eligible_until,r.lost_at,r.expired_at,r.dataset_epoch
    FROM eligible e LEFT JOIN orna_cloud_retention r ON r.user_id=?`)
    .bind(now,now,now,now,now,now,userId,userId).first();
  const dataset=row.dataset_epoch?{dataset_epoch:row.dataset_epoch}:{};
  const loss=row.lost_at??(!row.until_at?row.eligible_until:null);
  if(row.expired_at!=null||(loss!=null&&loss+CLOUD_RETENTION_MS<=now))
    return {allowed:false,state:'expired',...dataset};
  if(row.until_at!=null)return {allowed:true,state:'eligible',until:row.until_at,...dataset};
  if(row.user_id!=null)return {allowed:false,state:'retained',deadline:loss==null?null:loss+CLOUD_RETENTION_MS,...dataset};
  return {allowed:false,state:'unentitled'};
}


// Use this predicate inside cloud mutation transactions and gated read
// batches. With an active grant, only a recorded loss or expiry can lock
// the dataset; a never-entitled account has no grant and cannot pass.
// All placeholders are bound to the same user and server time.
export function cloudAccessCondition(userId,now,commercial,epoch){
  if(!commercial)return {sql:'1',args:[]};
  if(!validTime(now))throw Error('invalid_server_time');
  return {sql:`EXISTS (SELECT 1 FROM (${grants}) g WHERE g.user_id=?)
    AND NOT EXISTS (SELECT 1 FROM orna_cloud_retention r WHERE r.user_id=?
      AND (r.expired_at IS NOT NULL OR r.lost_at<=?-${CLOUD_RETENTION_MS}))${epoch===undefined?'':' AND COALESCE((SELECT dataset_epoch FROM orna_cloud_retention WHERE user_id=?),\'\')=?'}`,
    args:[now,now,now,now,now,now,userId,userId,now,...(epoch===undefined?[]:[userId,epoch])]};
}
