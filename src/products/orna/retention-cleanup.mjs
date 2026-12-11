// #198: bounded account-level retention cleanup, independent of the sync
// protocol. Only the dry run is wired to the Worker until client compatibility
// and production deletion approval have been completed.
import {CLOUD_RETENTION_MS} from './cloud-retention.mjs';

const DEFAULT_ACCOUNTS=8,DEFAULT_BATCH=80;
const validTime=value=>Number.isSafeInteger(value)&&value>=CLOUD_RETENTION_MS;
const bounded=(value,max)=>Number.isSafeInteger(value)&&value>=1&&value<=max;
const timeArgs=now=>[now,now-CLOUD_RETENTION_MS,now-2*3600000];
const clock='WITH clock(now,cutoff,fresh) AS (VALUES (?,?,?))';

// Prefer retaining bytes when billing history is missing, uncertain, or a
// newer grant may have existed. An expired local "active" paid snapshot is
// not confirmation that the provider stopped renewing the subscription.
// A canceled Paddle subscription is terminal; a past_due snapshot needs a
// recent successfully reconciled provider observation. Do not mistake an
// unprocessed event/checkout or an in-flight plan change for lost entitlement.
// The guard deliberately over-retains if recent grant history is ambiguous.
const eligible=`r.records_delete_at IS NOT NULL AND r.records_delete_at<=clock.now
  AND r.checked_at<=clock.now AND r.eligible_until IS NULL
  AND NOT EXISTS (SELECT 1 FROM orna_trials t WHERE t.user_id=r.user_id AND t.ends_at>clock.cutoff)
  AND NOT EXISTS (SELECT 1 FROM orna_admin_grants g WHERE g.user_id=r.user_id AND g.ends_at>clock.cutoff)
  AND NOT EXISTS (SELECT 1 FROM orna_admin_grant_audit a WHERE a.user_id=r.user_id AND a.changed_at>clock.cutoff)
  AND NOT EXISTS (SELECT 1 FROM orna_subscriptions s WHERE s.user_id=r.user_id AND
    (s.status NOT IN ('canceled','past_due') OR s.period_end_at>clock.cutoff
      OR (s.status='past_due' AND s.updated_at<clock.fresh)
      OR NOT EXISTS (SELECT 1 FROM orna_payment_identities i JOIN orna_payment_receipts p
        ON p.provider=i.provider AND p.event_id=i.pending_event_id
        WHERE i.user_id=s.user_id AND i.provider='paddle_live'
          AND p.processed_at>=s.updated_at)))
  AND NOT EXISTS (SELECT 1 FROM orna_payment_identities i WHERE i.user_id=r.user_id AND
    (i.provider<>'paddle_live'
      OR NOT EXISTS (SELECT 1 FROM orna_subscriptions s WHERE s.user_id=i.user_id)
      OR EXISTS (SELECT 1 FROM orna_paddle_live_events e
        WHERE e.resource_id=i.subscription_id AND e.processed_at IS NULL)))
  AND NOT EXISTS (SELECT 1 FROM orna_paddle_live_checkout c WHERE c.user_id=r.user_id AND
    (NOT EXISTS (SELECT 1 FROM orna_payment_identities i WHERE i.user_id=c.user_id)
      OR EXISTS (SELECT 1 FROM orna_payment_identities i WHERE i.user_id=c.user_id
        AND c.replaces_subscription_id=i.subscription_id AND c.bound_customer_id=i.customer_id)
      OR EXISTS (SELECT 1 FROM orna_paddle_live_events e
        WHERE e.resource_id=c.transaction_id AND e.processed_at IS NULL)))
  AND NOT EXISTS (SELECT 1 FROM orna_paddle_live_mutations m WHERE m.user_id=r.user_id)
  AND (EXISTS (SELECT 1 FROM orna_trials t WHERE t.user_id=r.user_id)
    OR EXISTS (SELECT 1 FROM orna_admin_grants g WHERE g.user_id=r.user_id)
    OR EXISTS (SELECT 1 FROM orna_admin_grant_audit a WHERE a.user_id=r.user_id
      AND a.plan='free' AND a.previous_plan IN ('plus','pro')
      AND NOT EXISTS (SELECT 1 FROM orna_admin_grant_audit later WHERE later.user_id=a.user_id AND later.changed_at>a.changed_at))
    OR EXISTS (SELECT 1 FROM orna_subscriptions s WHERE s.user_id=r.user_id))`;
const hasArchive=`EXISTS (SELECT 1 FROM orna_expired_cloud_datasets a WHERE a.user_id=r.user_id)`;
const hasLive=`(EXISTS (SELECT 1 FROM orna_library l WHERE l.user_id=r.user_id)
  OR EXISTS (SELECT 1 FROM orna_progress p WHERE p.user_id=r.user_id))`;
const guard=`EXISTS (SELECT 1 FROM orna_cloud_retention r CROSS JOIN clock
  WHERE r.user_id=? AND r.records_delete_at=? AND ${eligible})`;

async function candidates(db,now,limit){
  const result=await db.prepare(`${clock}
    SELECT r.user_id,r.records_delete_at FROM orna_cloud_retention r CROSS JOIN clock
    WHERE ${eligible} AND (${hasLive} OR NOT ${hasArchive})
    ORDER BY r.records_delete_at,r.user_id LIMIT ?`).bind(...timeArgs(now),limit).all();
  return result.results;
}

async function sample(db,account,batchSize){
  const user=account.user_id;
  const [library,progress]=await db.batch([
    db.prepare(`SELECT COUNT(*) AS n,COALESCE(SUM(bytes),0) AS bytes FROM (
      SELECT COALESCE(p.size_bytes,0)+COALESCE(m.cover_size,0) AS bytes
      FROM orna_library l
      LEFT JOIN orna_pdf_storage p ON p.user_id=l.user_id AND p.record_key=l.record_key
      LEFT JOIN orna_pdf_metadata m ON m.user_id=l.user_id AND m.record_key=l.record_key
      WHERE l.user_id=? ORDER BY l.record_key LIMIT ?)`).bind(user,batchSize),
    db.prepare(`SELECT COUNT(*) AS n FROM (
      SELECT record_key FROM orna_progress WHERE user_id=? ORDER BY record_key LIMIT ?)`).bind(user,batchSize)
  ]);
  return {libraryRows:library.results[0].n,progressRows:progress.results[0].n,bytes:library.results[0].bytes};
}

// Each account is rechecked INSIDE the same transaction as every DELETE.
// The cutoff and exact deadline must still match. A stale selection is harmless.
// Foreign keys detach at most one PDF and one cover pointer per library row;
// their immutable object journals remain available to the existing R2 GC.
// Never publish normal catalog tombstones for retention: that would delete
// device-local records on sync. Do not reset library_state/sequence here.
export async function purgeRetentionBatch(db,account,now=Date.now(),batchSize=DEFAULT_BATCH){
  if(!validTime(now)||!bounded(batchSize,DEFAULT_BATCH)||typeof account?.user_id!=='string'||
    !Number.isSafeInteger(account.records_delete_at))throw Error('invalid_retention_cleanup');
  const {user_id:user,records_delete_at:deadline}=account;
  const detach=table=>db.prepare(`${clock}
    DELETE FROM ${table} WHERE user_id=? AND record_key IN (
      SELECT record_key FROM ${table} WHERE user_id=? ORDER BY record_key LIMIT ?)
      AND ${guard} RETURNING record_key`)
    .bind(...timeArgs(now),user,user,batchSize,user,deadline);
  // Clear the schedule only when all active D1 data is detached. Legacy
  // archives need a separately reviewed migration; retain their due marker.
  // Detached R2 objects remain in their journals until physical GC succeeds.
  const finish=db.prepare(`${clock}
    UPDATE orna_cloud_retention SET records_delete_at=NULL
    WHERE user_id=? AND ${guard}
      AND NOT EXISTS (SELECT 1 FROM orna_library WHERE user_id=?)
      AND NOT EXISTS (SELECT 1 FROM orna_progress WHERE user_id=?)
      AND NOT EXISTS (SELECT 1 FROM orna_expired_cloud_datasets WHERE user_id=?)
    RETURNING user_id`).bind(...timeArgs(now),user,user,deadline,user,user,user);
  const [library,progress,completed]=await db.batch([detach('orna_library'),detach('orna_progress'),finish]);
  return {libraryRows:library.results.length,progressRows:progress.results.length,completed:completed.results.length===1};
}

// No persistent queue/cursor: the deadline and remaining rows are the work.
// The report describes only this bounded pass, never an unbounded exact
// total or an estimate of R2 bytes already removed.
export async function runRetentionCleanup(db,{now,dryRun=true,accountLimit=DEFAULT_ACCOUNTS,batchSize=DEFAULT_BATCH}={}){
  const scanTime=now??Date.now();
  if(!validTime(scanTime)||!bounded(accountLimit,32)||!bounded(batchSize,DEFAULT_BATCH)||typeof dryRun!=='boolean')throw Error('invalid_retention_cleanup');
  const rows=await candidates(db,scanTime,accountLimit+1);
  const report={dryRun,accounts:Math.min(rows.length,accountLimit),libraryRows:0,progressRows:0,bytes:0,
    completedAccounts:0,failedAccounts:0,moreAccounts:rows.length>accountLimit};
  for(const row of rows.slice(0,accountLimit)){
    try{
      const result=dryRun?await sample(db,row,batchSize):await purgeRetentionBatch(db,row,now??Date.now(),batchSize);
      report.libraryRows+=result.libraryRows;
      report.progressRows+=result.progressRows;
      report.bytes+=result.bytes??0;
      report.completedAccounts+=Number(result.completed===true);
    }catch{report.failedAccounts++;}
  }
  if(dryRun){
    // Count only a bounded sample of legacy archive accounts separately so
    // archive-only rows cannot clog the active cleanup candidate list.
    const archived=await db.prepare(`${clock} SELECT r.user_id FROM orna_cloud_retention r CROSS JOIN clock
      WHERE ${eligible} AND ${hasArchive} ORDER BY r.records_delete_at,r.user_id LIMIT ?`)
      .bind(...timeArgs(scanTime),accountLimit+1).all();
    report.legacyArchiveAccounts=Math.min(archived.results.length,accountLimit);
    report.moreLegacyArchiveAccounts=archived.results.length>accountLimit;
  }
  return report;
}
