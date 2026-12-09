// Retention is independent of authorization. A deletion date is never a grant
// or sufficient authority to delete anything.
export const CLOUD_RETENTION_MS=60*86400000;
const validTime=now=>Number.isSafeInteger(now)&&now>=0;

const grants=`SELECT user_id,period_end_at AS ends_at FROM orna_subscriptions
  WHERE status='active' AND period_start_at<=? AND period_end_at>?
  UNION ALL SELECT user_id,ends_at FROM orna_trials WHERE started_at<=? AND ends_at>?
  UNION ALL SELECT user_id,ends_at FROM orna_admin_grants WHERE started_at<=? AND ends_at>?`;

// Observe actual effective grant loss inside the same transaction as billing
// or admin changes. eligible_until is the last observed grant end, not a
// scheduled deletion date. Missing history does not prove loss.
// lost_at is a derived compatibility mirror for the old table CHECK;
// neither legacy column is read by this runtime.
export function retentionStatement(db,userId,now){
  if(!validTime(now))throw Error('invalid_server_time');
  return db.prepare(`WITH grants AS (${grants}),
    eligible AS (SELECT MAX(ends_at) AS until_at FROM grants WHERE user_id=?),
    decision AS (
      SELECT e.until_at,CASE WHEN e.until_at IS NOT NULL THEN NULL
        WHEN r.eligible_until IS NOT NULL THEN MIN(r.eligible_until,?)+${CLOUD_RETENTION_MS}
        ELSE r.records_delete_at END AS deadline,r.user_id,r.checked_at
      FROM eligible e LEFT JOIN orna_cloud_retention r ON r.user_id=?
    )
    INSERT INTO orna_cloud_retention(user_id,eligible_until,records_delete_at,checked_at,lost_at,expired_at)
    SELECT ?,until_at,deadline,?,CASE WHEN deadline IS NOT NULL THEN deadline-${CLOUD_RETENTION_MS} END,NULL
    FROM decision
    WHERE (until_at IS NOT NULL OR (user_id IS NOT NULL AND deadline IS NOT NULL))
      AND (checked_at IS NULL OR checked_at<=?)
      AND (until_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM orna_subscriptions
        WHERE user_id=? AND status IN ('pending','past_due') AND period_end_at>?))
    ON CONFLICT(user_id) DO UPDATE SET eligible_until=excluded.eligible_until,
      records_delete_at=excluded.records_delete_at,checked_at=excluded.checked_at,
      lost_at=excluded.lost_at,expired_at=NULL
    WHERE excluded.checked_at>=orna_cloud_retention.checked_at`)
    .bind(now,now,now,now,now,now,userId,now,userId,userId,now,now,userId,now);
}

// Observe natural expiry from the actual end, never from scan time. A
// never-observed or unknown grant must not be retroactively scheduled.
export async function reconcileCloudRetention(db,now=Date.now(),limit=100){
  if(!validTime(now)||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('invalid_retention_scan');
  const candidates=await db.prepare(`WITH grants AS (${grants}),
    active AS (SELECT user_id,MAX(ends_at) AS until_at FROM grants GROUP BY user_id)
    SELECT a.user_id FROM active a LEFT JOIN orna_cloud_retention r ON r.user_id=a.user_id
      WHERE r.user_id IS NULL OR r.eligible_until IS NULL OR r.eligible_until<>a.until_at OR r.records_delete_at IS NOT NULL
    UNION SELECT r.user_id FROM orna_cloud_retention r LEFT JOIN active a ON a.user_id=r.user_id
      WHERE r.eligible_until IS NOT NULL AND a.user_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM orna_subscriptions s WHERE s.user_id=r.user_id
          AND s.status IN ('pending','past_due') AND s.period_end_at>?)
    ORDER BY 1 LIMIT ?`).bind(now,now,now,now,now,now,now,limit).all();
  if(candidates.results.length)await db.batch(candidates.results.map(r=>retentionStatement(db,r.user_id,now)));
  return {checked:candidates.results.length};
}

export function retentionDeadline(row){
  const deadline=row?.records_delete_at??null;
  if(deadline!==null&&!validTime(deadline))throw Error('invalid_retention_state');
  return deadline;
}

// A stale deadline or a failed deadline-clear can never deny a valid grant.
// Keep legacy epoch tokens stable only for compatibility with shipped clients;
// no new epoch or archived dataset is created.
export async function cloudAccess(db,userId,now=Date.now()){
  if(!validTime(now))throw Error('invalid_server_time');
  const row=await db.prepare(`WITH grants AS (${grants}),
    eligible AS (SELECT MAX(ends_at) AS until_at FROM grants WHERE user_id=?)
    SELECT e.until_at,r.user_id,r.eligible_until,r.records_delete_at,r.dataset_epoch
    FROM eligible e LEFT JOIN orna_cloud_retention r ON r.user_id=?`)
    .bind(now,now,now,now,now,now,userId,userId).first();
  const legacy=row.dataset_epoch?{dataset_epoch:row.dataset_epoch}:{};
  if(row.until_at!=null)return {allowed:true,state:'eligible',until:row.until_at,...legacy};
  if(row.user_id!=null){
    const deadline=retentionDeadline(row)??(row.eligible_until==null?null:row.eligible_until+CLOUD_RETENTION_MS);
    return {allowed:false,state:'retained',deadline,...legacy};
  }
  return {allowed:false,state:'unentitled'};
}

export function cloudAccessCondition(userId,now,commercial,epoch){
  if(!commercial)return {sql:'1',args:[]};
  if(!validTime(now))throw Error('invalid_server_time');
  return {sql:`EXISTS (SELECT 1 FROM (${grants}) g WHERE g.user_id=?)${epoch===undefined?'':' AND COALESCE((SELECT dataset_epoch FROM orna_cloud_retention WHERE user_id=?),\'\')=?'}`,
    args:[now,now,now,now,now,now,userId,...(epoch===undefined?[]:[userId,epoch])]};
}
