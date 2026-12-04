import {commercializationEnabled} from './billing.mjs';
import {liveConfiguration,liveCheckoutOptions,readLivePrice,verifyLiveWebhook} from './paddle-live.mjs';
import {bindPaymentIdentity,reconcilePaymentEvent} from './payment-reconciliation.mjs';
const provider='paddle_live',api='https://api.paddle.com';
export const liveWebhookPath='/api/orna/live/paddle/webhook';
export const liveCheckoutPath='/api/products/orna/billing/v1/checkout';
const id=(v,p)=>typeof v==='string'&&v.startsWith(p+'_')&&/^[A-Za-z0-9_]{4,100}$/.test(v);
const ready=env=>!!env.AUTH_DB&&liveConfiguration(env).ready;
const priceId=(env,plan)=>plan==='plus'?env.PADDLE_LIVE_PLUS_PRICE_ID:env.PADDLE_LIVE_PRO_PRICE_ID;
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const row=(db,user)=>db.prepare('SELECT * FROM orna_paddle_live_checkout WHERE user_id=?').bind(user).first();
const identity=(db,user)=>db.prepare('SELECT provider,customer_id,subscription_id FROM orna_payment_identities WHERE user_id=?').bind(user).first();
export async function liveProviderRequest(env,path,transport=fetch,body,method=body===undefined?'GET':'POST'){
  if(!ready(env))throw Error('live_configuration');
  let response;try{response=await transport(api+path,{method,redirect:'manual',headers:{Authorization:'Bearer '+env.PADDLE_LIVE_API_KEY,'Paddle-Version':'1','Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(method==='PATCH'&&!path.endsWith('/preview')?60000:10000)});}catch{throw Error('live_provider_unavailable');}
  if(!response.ok){const e=Error('live_provider_unavailable');e.providerStatus=response.status;throw e;}
  let data;try{data=(await response.json()).data;}catch{throw Error('live_provider_response');}
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('live_provider_response');return data;
}
export async function liveCheckoutStatus(env,user){
  if(!ready(env))return {ready:false,checkout:null};
  const [checkout,linked]=await Promise.all([row(env.AUTH_DB,user),identity(env.AUTH_DB,user)]);
  // Never disclose another provider's customer ID, nor credentials other than Paddle.js token.
  return {ready:true,checkout:checkout?{plan:checkout.requested_plan,status:linked?'linked':checkout.transaction_id?'awaiting_payment':'creating'}:null,initialize:liveCheckoutOptions(env,linked?.provider===provider?linked.customer_id:null)};
}
export async function createLiveCheckout(env,user,plan,transport=fetch){
  if(!commercializationEnabled(env))throw Error('live_checkout_disabled');
  if(!ready(env))throw Error('live_configuration');
  if(!['plus','pro'].includes(plan))throw Error('invalid_plan');
  const db=env.AUTH_DB;
  if((await db.prepare('SELECT emailVerified FROM user WHERE id=?').bind(user).first())?.emailVerified!==1)throw Error('live_account_ineligible');
  if(await identity(db,user)||await db.prepare('SELECT 1 FROM orna_subscriptions WHERE user_id=?').bind(user).first())throw Error('live_existing_subscription');
  const existing=await row(db,user);
  if(existing){
    if(existing.requested_plan!==plan)throw Error('live_existing_checkout');
    if(!existing.transaction_id)throw Error('live_checkout_unresolved');
    return {transaction_id:existing.transaction_id,initialize:liveCheckoutOptions(env,null)};
  }
  const price=await readLivePrice(env,plan,transport),attempt=crypto.randomUUID();
  const reservation=await db.prepare(`INSERT INTO orna_paddle_live_checkout(user_id,attempt_id,requested_plan,created_at)
    SELECT id,?,?,? FROM user WHERE id=? AND emailVerified=1
    AND NOT EXISTS (SELECT 1 FROM orna_payment_identities WHERE user_id=user.id)
    AND NOT EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=user.id)
    ON CONFLICT(user_id) DO NOTHING`).bind(attempt,plan,Date.now(),user).run();
  if(reservation.meta.changes!==1)throw Error('live_existing_checkout');
  // No automatic second write after an ambiguous response. Reconciliation of
  // unresolved reservations requires an explicit, separately reviewed operator flow.
  const tx=await liveProviderRequest(env,'/transactions',transport,{items:[{price_id:price,quantity:1}],collection_mode:'automatic',currency_code:'USD',custom_data:{orna_live_attempt:attempt}});
  if(!id(tx.id,'txn'))throw Error('live_provider_response');
  const saved=await db.prepare('UPDATE orna_paddle_live_checkout SET transaction_id=? WHERE user_id=? AND attempt_id=? AND transaction_id IS NULL').bind(tx.id,user,attempt).run();
  if(saved.meta.changes!==1)throw Error('live_checkout_unresolved');
  return {transaction_id:tx.id,initialize:liveCheckoutOptions(env,null)};
}
const eventTypes=new Set(['transaction.completed','subscription.created','subscription.activated','subscription.updated','subscription.past_due','subscription.canceled','subscription.paused','subscription.resumed','subscription.trialing']);
export async function enqueueLiveEvent(env,event){
  if(!id(event?.event_id,'evt')||typeof event.event_type!=='string')throw Error('live_invalid_event');
  if(!eventTypes.has(event.event_type))return false;
  if(!id(event.data?.id,event.event_type==='transaction.completed'?'txn':'sub'))throw Error('live_invalid_event');
  const now=Date.now();
  await env.AUTH_DB.prepare('INSERT INTO orna_paddle_live_events(event_id,event_type,resource_id,received_at,retry_at) VALUES (?,?,?,?,?) ON CONFLICT(event_id) DO NOTHING').bind(event.event_id,event.event_type,event.data.id,now,now).run();
  return true;
}
export async function liveWebhookRequest(request,env,verifyIp){
  if(new URL(request.url).origin!==(env.AUTH_ORIGIN||'https://swordlab.dev'))return error(403,'invalid_origin');
  if(request.method!=='POST')return error(405,'method_not_allowed');
  if(!ready(env))return error(503,'live_configuration');
  let event;try{event=await verifyLiveWebhook(request,env,verifyIp);}catch(e){return error(e.message==='live_webhook_source'?403:e.message==='live_webhook_signature'?401:e.message==='live_webhook_body'?400:503,'live_webhook_rejected');}
  try{await enqueueLiveEvent(env,event);return json({ok:true});}catch(e){return error(e.message==='live_invalid_event'?400:503,'live_webhook_unavailable');}
}
export function normalizeLiveSubscription(sub,env,link,previous,marker=null){
  if(sub.id!==link.subscription_id||sub.customer_id!==link.customer_id||sub.currency_code!=='USD'||sub.collection_mode!=='automatic'||!Array.isArray(sub.items)||sub.items.length!==1||sub.items[0].quantity!==1)throw Error('live_subscription_mismatch');
  const plan=['plus','pro'].find(p=>priceId(env,p)===sub.items[0].price?.id);
  const status={active:'active',past_due:'past_due',canceled:'canceled',paused:'pending',trialing:'pending'}[sub.status];
  if(!plan||!status)throw Error('live_subscription_state');
  let start=Date.parse(sub.current_billing_period?.starts_at),end=Date.parse(sub.current_billing_period?.ends_at);
  if(!sub.current_billing_period&&status!=='active'){
    // Non-paying states never grant access. Preserve the last known period,
    // or record a non-entitling one-millisecond interval for a terminal first event.
    start=previous?.period_start_at??Date.parse(sub.started_at||sub.created_at);end=previous?.period_end_at??start+1;
  }
  if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(end)||end<=start)throw Error('live_subscription_period');
  return {...link,plan,status,period_start_at:start,period_end_at:end,pending_downgrade_at:plan==='plus'&&status==='active'&&Number.isSafeInteger(marker)&&start<marker&&marker<=end?marker:null,cancel_at_period_end:sub.scheduled_change?.action==='cancel'?1:0};
}
export async function readLiveCurrent(env,user,link,transport=fetch){
  const raw=await liveProviderRequest(env,'/subscriptions/'+link.subscription_id,transport);
  const [previous,markers]=await env.AUTH_DB.batch([
    env.AUTH_DB.prepare('SELECT * FROM orna_subscriptions WHERE user_id=?').bind(user),
    env.AUTH_DB.prepare('SELECT downgrade_effective_at FROM orna_payment_identities WHERE user_id=? AND provider=? AND subscription_id=? AND customer_id=?').bind(user,link.provider,link.subscription_id,link.customer_id)
  ]);
  const marker=markers.results[0]?.downgrade_effective_at??null;
  return {raw,marker,current:normalizeLiveSubscription(raw,env,link,previous.results[0],marker)};
}
async function applyEvent(env,event,transport){
  const db=env.AUTH_DB;let link,user;
  if(event.event_type==='transaction.completed'){
    const reservation=await db.prepare('SELECT * FROM orna_paddle_live_checkout WHERE transaction_id=?').bind(event.resource_id).first();
    // Renewal and unrelated transactions cannot bind a new identity. Their
    // subscription lifecycle events independently reconcile known identities.
    if(!reservation)return;
    user=reservation.user_id;
    const tx=await liveProviderRequest(env,'/transactions/'+event.resource_id,transport);
    if(tx.id!==reservation.transaction_id||tx.status!=='completed'||tx.collection_mode!=='automatic'||tx.currency_code!=='USD'||tx.custom_data?.orna_live_attempt!==reservation.attempt_id||!Array.isArray(tx.items)||tx.items.length!==1||tx.items[0].price?.id!==priceId(env,reservation.requested_plan)||tx.items[0].quantity!==1||!id(tx.customer_id,'ctm')||!id(tx.subscription_id,'sub'))throw Error('live_transaction_mismatch');
    link={provider,customer_id:tx.customer_id,subscription_id:tx.subscription_id};
    // Validate provider subscription before binding. Binding is idempotent and
    // never grants entitlement on its own. A crash can retry safely.
    normalizeLiveSubscription(await liveProviderRequest(env,'/subscriptions/'+link.subscription_id,transport),env,link,await db.prepare('SELECT * FROM orna_subscriptions WHERE user_id=?').bind(user).first());
    if(!await bindPaymentIdentity(db,user,link))throw Error('live_identity_conflict');
  }else{
    const found=await db.prepare('SELECT user_id,provider,customer_id,subscription_id FROM orna_payment_identities WHERE provider=? AND subscription_id=?').bind(provider,event.resource_id).first();
    // An early subscription event cannot bind an identity. The completed
    // transaction later fetches the authoritative current subscription.
    if(!found)return;
    ({user_id:user,...link}=found);
  }
  const result=await reconcilePaymentEvent(db,{...link,event_id:event.event_id},async()=>(await readLiveCurrent(env,user,link,transport)).current);
  if(!['applied','duplicate'].includes(result))throw Error('live_reconciliation_retry');
}
export async function processLiveEvents(env,transport=fetch,now=Date.now(),limit=12){
  const result={processed:0,failed:0};if(!ready(env))return result;
  const db=env.AUTH_DB;
  const {results:events}=await db.prepare('SELECT * FROM orna_paddle_live_events WHERE processed_at IS NULL AND retry_at<=? ORDER BY retry_at,event_id LIMIT ?').bind(now,Math.min(12,Math.max(1,limit))).all();
  // Leases prevent overlapping webhook/cron workers from processing a job twice.
  const handle=async event=>{
    const lease=Math.max(now,Date.now())+120000;
    const claim=await db.prepare('UPDATE orna_paddle_live_events SET retry_at=?,attempts=attempts+1 WHERE event_id=? AND processed_at IS NULL AND retry_at=?').bind(lease,event.event_id,event.retry_at).run();
    if(claim.meta.changes!==1)return;
    try{await applyEvent(env,event,transport);await db.prepare('UPDATE orna_paddle_live_events SET processed_at=? WHERE event_id=? AND retry_at=? AND processed_at IS NULL').bind(Date.now(),event.event_id,lease).run();result.processed++;}
    catch{const delay=Math.min(3600000,60000*2**Math.min(event.attempts,6));await db.prepare('UPDATE orna_paddle_live_events SET retry_at=? WHERE event_id=? AND retry_at=? AND processed_at IS NULL').bind(now+delay,event.event_id,lease).run();result.failed++;}
  };
  for(let offset=0;offset<events.length;offset+=3)await Promise.all(events.slice(offset,offset+3).map(handle));
  return result;
}
