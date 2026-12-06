import {retentionStatement} from './cloud-retention.mjs';
// Orna plan catalog, entitlement contract and trial lifecycle. No payment
// provider, checkout or quota enforcement on existing cloud routes yet.
const DAY_MS=86400000;
export const TRIAL_DURATION_MS=7*DAY_MS;
const plan=(id,price,records,bytes,devices,local)=>Object.freeze({
  id,monthly_price_usd_cents:price,
  limits:Object.freeze({local_records:null,synced_records:records,storage_bytes:bytes,devices}),
  capabilities:Object.freeze({
    cloud_sync:id!=='free',
    library_sync:id!=='free',
    online_pdf_progress_sync:id!=='free',
    online_pdf_storage:id!=='free',
    local_pdf_progress_sync:id!=='free',
    local_pdf_storage:local,
    local_pdf_sync:local // legacy alias for file storage
  })
});
export const plans=Object.freeze({
  free:plan('free',0,0,0,1,false),
  plus:plan('plus',500,1000,20_000_000_000,3,false),
  pro:plan('pro',1000,null,100_000_000_000,10,true)
});
// Only deployment-controlled exact opt-in enables this surface. Missing or
// malformed configuration is OFF. This does not modify legacy cloud behavior.
export const commercializationEnabled=env=>env?.ORNA_COMMERCIALIZATION_ENABLED==='true';
// Access and monetization are independent. Missing or malformed purchase flags fail closed.
export const checkoutEnabled=env=>commercializationEnabled(env)&&env?.ORNA_CHECKOUT_ENABLED==='true';
// Cloud access can be enforced before checkout and trial launch.
export const cloudEntitlementsEnabled=env=>commercializationEnabled(env)||env?.ORNA_CLOUD_ENTITLEMENTS_ENABLED==='true';

const commercialRoots=[
  '/products/orna/pricing',
  '/console/orna/subscription',
  '/console/orna/devices',
  '/api/products/orna/billing',
  '/api/orna/v1/billing'
];
export function isCommercialRoute(path){
  // Match direct asset entry points too, not merely navigation links.
  // Re-normalize encoded path segments before checking the reserved roots.
  let decoded=path;
  try{decoded=decodeURIComponent(path);}catch{/* malformed path is not a valid asset route */}
  const normalized=new URL('https://swordlab.dev'+decoded.replaceAll('\\','/').replace(/\/+/g,'/')).pathname;
  return commercialRoots.some(root=>normalized===root||normalized.startsWith(root+'/'));
}

// Only exact, read-only informational HTML entry points bypass the release gate.
const prelaunchPages=new Set(['/products/orna/pricing','/console/orna/subscription','/console/orna/devices']
  .flatMap(root=>[root,root+'/',root+'/index.html']));
export const isPrelaunchPage=(path,method)=>['GET','HEAD'].includes(method)&&prelaunchPages.has(path);

const isTime=value=>Number.isSafeInteger(value)&&value>=0;
const statuses=new Set(['pending','active','past_due','canceled']);
function subscriptionView(row,now){
  if(row==null)return null;
  if(!['plus','pro'].includes(row.plan)||!statuses.has(row.status)||
    !isTime(row.period_start_at)||!isTime(row.period_end_at)||row.period_end_at<=row.period_start_at||
    ![0,1].includes(row.cancel_at_period_end)||!isTime(row.updated_at))throw Error('invalid_subscription_state');
  const pending=row.pending_downgrade_at;
  if(pending!=null&&(!isTime(pending)||row.plan!=='plus'||pending<=row.period_start_at||pending>row.period_end_at))throw Error('invalid_subscription_state');
  const retained=row.status==='active'&&pending!=null&&now<pending;
  return {plan:retained?'pro':row.plan,...(retained?{pending_plan:'plus',pending_effective_at:pending}:{}),status:row.status,period_start_at:row.period_start_at,period_end_at:row.period_end_at,
    cancel_at_period_end:row.cancel_at_period_end===1,
    active:row.status==='active'&&row.period_start_at<=now&&now<row.period_end_at};
}
function trialView(row,now){
  if(row==null)return {status:'not_started',started_at:null,ends_at:null};
  if(!isTime(row.started_at)||!isTime(row.ends_at)||row.ends_at-row.started_at!==TRIAL_DURATION_MS)throw Error('invalid_trial_state');
  return {status:now<row.started_at?'pending':now<row.ends_at?'active':'expired',
    started_at:row.started_at,ends_at:row.ends_at};
}
const rank={free:0,plus:1,pro:2};
function grantView(row,now){
  if(row==null)return null;
  if(!['plus','pro'].includes(row.plan)||!isTime(row.started_at)||!isTime(row.ends_at)||row.ends_at<=row.started_at)throw Error('invalid_admin_grant');
  return {plan:row.plan,started_at:row.started_at,ends_at:row.ends_at,active:row.started_at<=now&&now<row.ends_at};
}
export function resolveEntitlements(subscriptionRow,trialRow,now=Date.now(),grantRow=null){
  if(!isTime(now))throw Error('invalid_server_time');
  const subscription=subscriptionView(subscriptionRow,now),trial=trialView(trialRow,now);
  // A paid subscription is authoritative while active. An unexpired trial
  // grants Pro only when no active paid period applies. Retention is tracked separately; past_due does not imply a paid grant.
  let source=subscription?.active?'subscription':trial.status==='active'?'trial':'free';
  let effective_plan=source==='subscription'?subscription.plan:source==='trial'?'pro':'free';
  const admin_grant=grantView(grantRow,now);
  if(admin_grant?.active&&rank[admin_grant.plan]>rank[effective_plan]){
    source='admin_grant';effective_plan=admin_grant.plan;
  }
  return {schema_version:1,server_time_ms:now,effective_plan,source,entitlements:plans[effective_plan],trial,subscription,admin_grant};
}
// Transactional counterpart to resolveEntitlements for quota checks that
// must observe the same D1 snapshot as the write. Bind userId, then server time.
// The paid period takes precedence over trial; a grant can only raise the plan.
export const effectivePlanSql=`SELECT CASE
  WHEN g.plan='pro' THEN 'pro'
  WHEN s.plan='pro' OR (s.plan='plus' AND s.pending_downgrade_at>p.now) THEN 'pro'
  WHEN s.plan='plus' THEN 'plus'
  WHEN t.user_id IS NOT NULL THEN 'pro'
  WHEN g.plan='plus' THEN 'plus'
  ELSE 'free' END
  FROM (SELECT ? AS user_id,? AS now) p
  LEFT JOIN orna_subscriptions s ON s.user_id=p.user_id AND s.status='active'
    AND s.period_start_at<=p.now AND s.period_end_at>p.now
  LEFT JOIN orna_trials t ON t.user_id=p.user_id AND t.started_at<=p.now AND t.ends_at>p.now
  LEFT JOIN orna_admin_grants g ON g.user_id=p.user_id AND g.started_at<=p.now AND g.ends_at>p.now`;

// Bulk lookup keeps the admin list bounded to three queries per page.
export async function getEntitlementsMany(db,userIds,now=Date.now()){
  if(!userIds.length)return new Map();
  const args=userIds.map(()=>'?').join(',');
  const results=await db.batch(['orna_subscriptions','orna_trials','orna_admin_grants'].map(table=>
    db.prepare('SELECT * FROM '+table+' WHERE user_id IN ('+args+')').bind(...userIds)));
  const [subscriptions,trials,grants]=results.map(r=>new Map(r.results.map(row=>[row.user_id,row])));
  return new Map(userIds.map(id=>[id,resolveEntitlements(subscriptions.get(id),trials.get(id),now,grants.get(id))]));
}
export async function getEntitlements(db,userId){
  return (await getEntitlementsMany(db,[userId])).get(userId);
}

// Internal trusted mutation. Paid subscriptions are reconciled separately by
// their provider; never synthesize or overwrite a provider subscription.
export async function setAccountGrant(db,userId,{plan,ends_at,reason=''},actor,now=Date.now()){
  if(!isTime(now)||!['free','plus','pro'].includes(plan)||
     (plan==='free'?ends_at!==null:!isTime(ends_at)||ends_at<=now||ends_at>8640000000000000)||
     typeof actor!=='string'||!actor||actor.length>256||
     typeof reason!=='string'||reason.length>500)throw Error('invalid_grant_request');
  const audit=db.prepare(`INSERT INTO orna_admin_grant_audit(id,user_id,actor,changed_at,previous_plan,previous_ends_at,plan,ends_at,reason)
    SELECT ?,u.id,?,?,g.plan,g.ends_at,?,?,? FROM user u LEFT JOIN orna_admin_grants g ON g.user_id=u.id WHERE u.id=?`)
    .bind(crypto.randomUUID(),actor,now,plan,ends_at,reason.trim(),userId);
  const write=plan==='free'?db.prepare('DELETE FROM orna_admin_grants WHERE user_id=?').bind(userId):
    db.prepare(`INSERT INTO orna_admin_grants(user_id,plan,started_at,ends_at,updated_by)
      SELECT id,?,?,?,? FROM user WHERE id=?
      ON CONFLICT(user_id) DO UPDATE SET plan=excluded.plan,started_at=excluded.started_at,ends_at=excluded.ends_at,updated_by=excluded.updated_by`)
      .bind(plan,now,ends_at,actor,userId);
  // Capture the previous eligibility interval before changing the grant and
  // the new one afterward, in the same transaction as the audit.
  const [,logged]=await db.batch([retentionStatement(db,userId,now),audit,write,retentionStatement(db,userId,now)]);
  // Audit is the second statement, and only existing accounts can be mutated.
  return logged.meta.changes===1;
}

// Eligibility policy: verified existing and newly registered accounts may
// claim once, provided they have never had a subscription snapshot. A paid,
// pending or canceled subscription does not create a second trial opportunity.
// The activation transaction has no provider calls or payment side effects.
function trialQueries(db,userId){
  return [
    db.prepare('SELECT emailVerified FROM user WHERE id=?').bind(userId),
    db.prepare('SELECT * FROM orna_subscriptions WHERE user_id=?').bind(userId),
    db.prepare('SELECT started_at,ends_at FROM orna_trials WHERE user_id=?').bind(userId),
    db.prepare('SELECT * FROM orna_admin_grants WHERE user_id=?').bind(userId)
  ];
}
function trialStatus(results,now){
  const [account,subscription,trial,grant]=results.map(r=>r.results[0]??null);
  const view=resolveEntitlements(subscription,trial,now,grant);
  const reason=account?.emailVerified!==1?'account_ineligible':trial?'trial_used':subscription?'subscription_exists':null;
  return {...view,eligible:reason===null,reason};
}
export async function getTrialStatus(db,userId,now=Date.now()){
  return trialStatus(await db.batch(trialQueries(db,userId)),now);
}
export async function activateTrial(db,userId,now){
  const startedAt=now===undefined?Date.now():now;
  if(!isTime(startedAt)||!isTime(startedAt+TRIAL_DURATION_MS))throw Error('invalid_server_time');
  // Check eligibility and insert in a single statement; the PK and conflict
  // handling serialize concurrent activations, including cross-device retries.
  // D1 batches are transactional: return the committed snapshot from this batch.
  // Observe the preceding entitlement loss before creating a new grant.
  // A late first trial must not erase an expired retention window.
  const [,,, ...results]=await db.batch([
    retentionStatement(db,userId,startedAt),
    db.prepare(`INSERT INTO orna_trials(user_id,started_at,ends_at)
      SELECT id,?,? FROM user WHERE id=? AND emailVerified=1
      AND NOT EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=user.id)
      ON CONFLICT(user_id) DO NOTHING`).bind(startedAt,startedAt+TRIAL_DURATION_MS,userId),
    retentionStatement(db,userId,startedAt),
    ...trialQueries(db,userId)
  ]);
  // Resolve at response time in production, including concurrent retries.
  // The optional explicit clock is used only by deterministic service tests.
  return trialStatus(results,now===undefined?Date.now():now);
}
