const validTime=now=>Number.isSafeInteger(now)&&now>=0;

const grants=`SELECT user_id,period_end_at AS ends_at FROM orna_subscriptions
  WHERE status='active' AND period_start_at<=? AND period_end_at>?
  UNION ALL SELECT user_id,ends_at FROM orna_trials WHERE started_at<=? AND ends_at>?
  UNION ALL SELECT user_id,ends_at FROM orna_admin_grants WHERE started_at<=? AND ends_at>?`;

// Entitlement loss is non-destructive. Authorization is independent of legacy retention tables.
export async function cloudAccess(db,userId,now=Date.now()){
  if(!validTime(now))throw Error('invalid_server_time');
  const row=await db.prepare(`WITH grants AS (${grants}),
    eligible AS (SELECT MAX(ends_at) AS until_at FROM grants WHERE user_id=?)
    SELECT e.until_at,(EXISTS (SELECT 1 FROM orna_trials WHERE user_id=? AND started_at<=?)
      OR EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=? AND period_start_at<=?)
      OR EXISTS (SELECT 1 FROM orna_admin_grants WHERE user_id=? AND started_at<=?)) AS had_grant
    FROM eligible e`)
    .bind(now,now,now,now,now,now,userId,userId,now,userId,now,userId,now).first();
  if(row.until_at!=null)return {allowed:true,state:'eligible',until:row.until_at};
  return {allowed:false,state:row.had_grant?'retained':'unentitled'};
}

export function cloudAccessCondition(userId,now,commercial,epoch){
  if(!commercial)return {sql:'1',args:[]};
  if(!validTime(now))throw Error('invalid_server_time');
  // Reject obsolete nonempty epoch headers without consulting legacy tables.
  if(epoch!==undefined&&epoch!=='')return {sql:'0',args:[]};
  return {sql:`EXISTS (SELECT 1 FROM (${grants}) g WHERE g.user_id=?)`,
    args:[now,now,now,now,now,now,userId]};
}
