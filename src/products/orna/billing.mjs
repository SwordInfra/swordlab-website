// Orna plan catalog and read-only entitlement contract. No provider, checkout,
// trial activation or enforcement on existing cloud routes in phase 1.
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
    local_pdf_sync:local
  })
});
export const plans=Object.freeze({
  free:plan('free',0,0,0,0,false),
  plus:plan('plus',500,1000,20_000_000_000,3,false),
  pro:plan('pro',1000,null,100_000_000_000,10,true)
});
// Only deployment-controlled exact opt-in enables this surface. Missing or
// malformed configuration is OFF. This does not modify legacy cloud behavior.
export const commercializationEnabled=env=>env?.ORNA_COMMERCIALIZATION_ENABLED==='true';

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

const isTime=value=>Number.isSafeInteger(value)&&value>=0;
const statuses=new Set(['pending','active','past_due','canceled']);
function subscriptionView(row,now){
  if(row==null)return null;
  if(!['plus','pro'].includes(row.plan)||!statuses.has(row.status)||
    !isTime(row.period_start_at)||!isTime(row.period_end_at)||row.period_end_at<=row.period_start_at||
    ![0,1].includes(row.cancel_at_period_end)||!isTime(row.updated_at))throw Error('invalid_subscription_state');
  return {plan:row.plan,status:row.status,period_start_at:row.period_start_at,period_end_at:row.period_end_at,
    cancel_at_period_end:row.cancel_at_period_end===1,
    active:row.status==='active'&&row.period_start_at<=now&&now<row.period_end_at};
}
function trialView(row,now){
  if(row==null)return {status:'not_started',started_at:null,ends_at:null};
  if(!isTime(row.started_at)||!isTime(row.ends_at)||row.ends_at-row.started_at!==TRIAL_DURATION_MS)throw Error('invalid_trial_state');
  return {status:now<row.started_at?'pending':now<row.ends_at?'active':'expired',
    started_at:row.started_at,ends_at:row.ends_at};
}
export function resolveEntitlements(subscriptionRow,trialRow,now=Date.now()){
  if(!isTime(now))throw Error('invalid_server_time');
  const subscription=subscriptionView(subscriptionRow,now),trial=trialView(trialRow,now);
  // A paid subscription is authoritative while active. An unexpired trial
  // grants Pro only when no active paid period applies. Grace/retention policy
  // will be defined separately; past_due does not imply a paid grant.
  const source=subscription?.active?'subscription':trial.status==='active'?'trial':'free';
  const effective_plan=source==='subscription'?subscription.plan:source==='trial'?'pro':'free';
  return {schema_version:1,server_time_ms:now,effective_plan,source,entitlements:plans[effective_plan],trial,subscription};
}
export async function getEntitlements(db,userId){
  const [subscriptions,trials]=await db.batch([
    db.prepare('SELECT plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at FROM orna_subscriptions WHERE user_id=?').bind(userId),
    db.prepare('SELECT started_at,ends_at FROM orna_trials WHERE user_id=?').bind(userId)
  ]);
  return resolveEntitlements(subscriptions.results[0]??null,trials.results[0]??null);
}
