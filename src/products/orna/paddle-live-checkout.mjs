import {checkoutEnabled} from './billing.mjs';
import {liveConfiguration,liveCheckoutOptions,readLivePrice,verifyLiveWebhook} from './paddle-live.mjs';
import {bindPaymentIdentity,reconcilePaymentEvent} from './payment-reconciliation.mjs';
import {reconcileLiveAdjustment,scanAdjustments} from './paddle-live-adjustments.mjs';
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
export async function liveProviderRequest(env,path,transport=fetch,body,method=body===undefined?'GET':'POST',withMeta=false){
  if(!ready(env))throw Error('live_configuration');
  let response;try{response=await transport(api+path,{method,redirect:'manual',headers:{Authorization:'Bearer '+env.PADDLE_LIVE_API_KEY,'Paddle-Version':'1','Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(method==='PATCH'&&!path.endsWith('/preview')?60000:10000)});}catch{throw Error('live_provider_unavailable');}
  if(!response.ok){const e=Error('live_provider_unavailable');e.providerStatus=response.status;throw e;}
  let result;try{result=await response.json();}catch{throw Error('live_provider_response');}
  if(withMeta)return result;
  const data=result?.data;
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('live_provider_response');return data;
}
const pendingCheckout=(checkout,linked)=>!!checkout&&(!linked||(linked.provider===provider&&checkout.replaces_subscription_id===linked.subscription_id&&checkout.bound_customer_id===linked.customer_id));
const checkoutResult=(env,transactionId,customer)=>({transaction_id:transactionId,initialize:liveCheckoutOptions(env,customer??null)});
export const identityStatement=(db,user)=>db.prepare('SELECT provider,customer_id,subscription_id FROM orna_payment_identities WHERE user_id=?').bind(user);
export const reservationStatement=(db,user)=>db.prepare('SELECT * FROM orna_paddle_live_checkout WHERE user_id=?').bind(user);
async function checkoutState(db,user){
  const [reservations,identities,subscriptions]=await db.batch([
    reservationStatement(db,user),
    identityStatement(db,user),
    db.prepare('SELECT * FROM orna_subscriptions WHERE user_id=?').bind(user)
  ]);
  return {checkout:reservations.results[0]??null,linked:identities.results[0]??null,subscription:subscriptions.results[0]??null};
}
export async function liveCheckoutStatus(env,user){
  if(!ready(env))return {ready:false,checkout:null};
  return checkoutView(env,await checkoutState(env.AUTH_DB,user));
}
export function checkoutView(env,{checkout,linked,subscription}){
  const pending=pendingCheckout(checkout,linked);
  return {ready:true,checkout:checkout?{plan:checkout.requested_plan,status:pending?(checkout.transaction_id?'awaiting_payment':'creating'):'linked'}:null,
    can_resubscribe:!pending&&linked?.provider===provider&&subscription?.status==='canceled',
    initialize:liveCheckoutOptions(env,linked?.provider===provider?linked.customer_id:null)};
}
const assertCheckoutEnabled=env=>{
  if(!checkoutEnabled(env))throw Error('live_checkout_disabled');
  if(!ready(env))throw Error('live_configuration');
};
const sameAttempt=(tx,checkout,env)=>id(tx?.id,'txn')&&tx.collection_mode==='automatic'&&tx.currency_code==='USD'&&tx.custom_data?.orna_live_attempt===checkout.attempt_id&&Array.isArray(tx.items)&&tx.items.length===1&&tx.items[0].price?.id===priceId(env,checkout.requested_plan)&&tx.items[0].quantity===1&&(!checkout.bound_customer_id||tx.customer_id===checkout.bound_customer_id);
const attachTransaction=async(db,checkout,txn)=>{
  const saved=await db.prepare('UPDATE orna_paddle_live_checkout SET transaction_id=? WHERE user_id=? AND attempt_id=? AND transaction_id IS NULL').bind(txn,checkout.user_id,checkout.attempt_id).run();
  if(saved.meta.changes===1)return;
  const current=await row(db,checkout.user_id);
  if(current?.attempt_id!==checkout.attempt_id||current.transaction_id!==txn)throw Error('live_checkout_unresolved');
};
const deletePending=async(db,checkout)=>db.prepare(`DELETE FROM orna_paddle_live_checkout WHERE user_id=? AND attempt_id=? AND transaction_id IS ?
  AND (NOT EXISTS(SELECT 1 FROM orna_payment_identities WHERE user_id=?) OR EXISTS(
    SELECT 1 FROM orna_payment_identities WHERE user_id=? AND provider=? AND subscription_id=? AND customer_id=?))`)
  .bind(checkout.user_id,checkout.attempt_id,checkout.transaction_id,checkout.user_id,checkout.user_id,provider,checkout.replaces_subscription_id??null,checkout.bound_customer_id??null).run();
export async function createLiveCheckout(env,user,plan,transport=fetch){
  assertCheckoutEnabled(env);
  if(!['plus','pro'].includes(plan))throw Error('invalid_plan');
  const db=env.AUTH_DB;
  if((await db.prepare('SELECT emailVerified FROM user WHERE id=?').bind(user).first())?.emailVerified!==1)throw Error('live_account_ineligible');
  const {checkout:existing,linked,subscription}=await checkoutState(db,user);
  if(linked&&(linked.provider!==provider||!id(linked.customer_id,'ctm')||!id(linked.subscription_id,'sub')||subscription?.status!=='canceled'))throw Error('live_existing_subscription');
  if(!linked&&subscription)throw Error('live_existing_subscription');
  if(pendingCheckout(existing,linked)){
    if(existing.requested_plan!==plan)throw Error('live_existing_checkout');
    if(!existing.transaction_id)throw Error('live_checkout_unresolved');
    const result=await recoverLiveCheckout(env,user,transport);
    return result.result==='recovered'?checkoutResult(env,result.transaction_id,existing.bound_customer_id):result;
  }
  // A canceled subscription is terminal at Paddle; do not trust local expiry
  // or a scheduled cancellation. Reuse the existing customer for resubscription.
  if(linked){
    const {current}=await readLiveCurrent(env,user,linked,transport);
    if(current.status!=='canceled')throw Error('live_existing_subscription');
  }
  const price=await readLivePrice(env,plan,transport),attempt=crypto.randomUUID(),created=Date.now();
  const reservation=linked?await db.prepare(`INSERT INTO orna_paddle_live_checkout(user_id,attempt_id,requested_plan,created_at,replaces_subscription_id,bound_customer_id)
    SELECT id,?,?,?,?,? FROM user WHERE id=? AND emailVerified=1
    AND EXISTS (SELECT 1 FROM orna_payment_identities i JOIN orna_subscriptions s ON s.user_id=i.user_id WHERE i.user_id=user.id AND i.provider=? AND i.customer_id=? AND i.subscription_id=? AND s.status='canceled')
    AND NOT EXISTS (SELECT 1 FROM orna_paddle_live_mutations WHERE user_id=user.id)
    ON CONFLICT(user_id) DO UPDATE SET attempt_id=excluded.attempt_id,requested_plan=excluded.requested_plan,created_at=excluded.created_at,transaction_id=NULL,replaces_subscription_id=excluded.replaces_subscription_id,bound_customer_id=excluded.bound_customer_id
    WHERE orna_paddle_live_checkout.attempt_id=? AND (orna_paddle_live_checkout.replaces_subscription_id IS NULL OR orna_paddle_live_checkout.replaces_subscription_id<>excluded.replaces_subscription_id)`)
    .bind(attempt,plan,created,linked.subscription_id,linked.customer_id,user,provider,linked.customer_id,linked.subscription_id,existing?.attempt_id??null).run():
    await db.prepare(`INSERT INTO orna_paddle_live_checkout(user_id,attempt_id,requested_plan,created_at)
      SELECT id,?,?,? FROM user WHERE id=? AND emailVerified=1
      AND NOT EXISTS (SELECT 1 FROM orna_payment_identities WHERE user_id=user.id)
      AND NOT EXISTS (SELECT 1 FROM orna_subscriptions WHERE user_id=user.id)
      ON CONFLICT(user_id) DO NOTHING`).bind(attempt,plan,created,user).run();
  if(reservation.meta.changes!==1)throw Error('live_existing_checkout');
  const checkout={user_id:user,attempt_id:attempt,requested_plan:plan,transaction_id:null,replaces_subscription_id:linked?.subscription_id??null,bound_customer_id:linked?.customer_id??null};
  let tx;
  try{
    tx=await liveProviderRequest(env,'/transactions',transport,{items:[{price_id:price,quantity:1}],collection_mode:'automatic',currency_code:'USD',custom_data:{orna_live_attempt:attempt},...(linked?{customer_id:linked.customer_id}:{})});
  }catch(e){
    // Only explicit rejection is safe to release. Ambiguous failures stay locked.
    if([400,401,403,404,422,429].includes(e.providerStatus))await deletePending(db,checkout);
    throw e;
  }
  if(!sameAttempt(tx,checkout,env)||!['draft','ready'].includes(tx.status)||tx.subscription_id!==null)throw Error('live_provider_response');
  await attachTransaction(db,checkout,tx.id);
  return checkoutResult(env,tx.id,checkout.bound_customer_id);
}
// A complete bounded search may recover an exact opaque attempt. No match
// does NOT prove that creation never happened; retain the reservation.
export async function recoverLiveCheckout(env,user,transport=fetch,expectedTransaction=null){
  assertCheckoutEnabled(env);const db=env.AUTH_DB,{checkout,linked}=await checkoutState(db,user);
  if(!pendingCheckout(checkout,linked)||(expectedTransaction!==null&&checkout.transaction_id!==expectedTransaction))throw Error('live_checkout_unresolved');
  let transactionId=checkout.transaction_id;
  if(!transactionId){
    if(Date.now()-checkout.created_at<120000)throw Error('live_recovery_too_early');
    const params=new URLSearchParams({'created_at[GTE]':new Date(checkout.created_at-60000).toISOString(),origin:'api',order_by:'id[ASC]',per_page:'30'});
    let match=null,complete=false;const seen=new Set();
    for(let page=0;page<5;page++){
      const result=await liveProviderRequest(env,'/transactions?'+params,transport,undefined,'GET',true);
      if(!Array.isArray(result?.data)||typeof result.meta?.pagination?.has_more!=='boolean')throw Error('live_checkout_unresolved');
      for(const tx of result.data){
        if(tx.custom_data?.orna_live_attempt!==checkout.attempt_id)continue;
        if(match||tx.origin!=='api'||!sameAttempt(tx,checkout,env))throw Error('live_checkout_unresolved');
        match=tx;
      }
      if(!result.meta.pagination.has_more){complete=true;break;}
      const last=result.data.at(-1)?.id;
      if(!id(last,'txn')||seen.has(last))throw Error('live_checkout_unresolved');
      seen.add(last);params.set('after',last);
    }
    if(!complete||!match)throw Error('live_checkout_unresolved');
    transactionId=match.id;
  }
  // Independently GET the specific transaction; do not use list projection
  // or browser-supplied IDs as proof of payment.
  const tx=await liveProviderRequest(env,'/transactions/'+transactionId,transport);
  if(tx.id!==transactionId||(!checkout.transaction_id&&tx.origin!=='api')||!sameAttempt(tx,checkout,env)||!['draft','ready','paid','completed','canceled'].includes(tx.status))throw Error('live_checkout_unresolved');
  await attachTransaction(db,checkout,tx.id);
  if(tx.status==='completed'){
    await enqueueLiveEvent(env,{event_id:'evt_recover_'+tx.id,event_type:'transaction.completed',data:{id:tx.id}});
    return {result:'processing'};
  }
  if(tx.status==='paid')return {result:'processing'};
  if(tx.status==='canceled'){
    if(tx.subscription_id!==null||(await deletePending(db,{...checkout,transaction_id:tx.id})).meta.changes!==1)throw Error('live_checkout_unresolved');
    return {result:'canceled'};
  }
  if(tx.subscription_id!==null)throw Error('live_checkout_unresolved');
  return {result:'recovered',...checkoutResult(env,tx.id,checkout.bound_customer_id)};
}
// The provider's _ptxn query is a hint, not authentication. Resolve only
// the user's existing checkout or a payment transaction for the currently
// bound subscription. Never create a transaction or bind a new identity here.
export async function resolveLivePaymentLink(env,user,transactionId,transport=fetch){
  assertCheckoutEnabled(env);
  if(!id(transactionId,'txn'))throw Error('live_payment_link_unavailable');
  const db=env.AUTH_DB,{checkout,linked}=await checkoutState(db,user);
  if(pendingCheckout(checkout,linked)&&checkout.transaction_id===transactionId)
    return recoverLiveCheckout(env,user,transport,transactionId);
  if(!linked||linked.provider!==provider||!id(linked.customer_id,'ctm')||!id(linked.subscription_id,'sub'))throw Error('live_payment_link_unavailable');
  // Provider-issued renewal and payment-method-update links have no
  // local checkout reservation. Both customer AND subscription must match.
  const tx=await liveProviderRequest(env,'/transactions/'+transactionId,transport);
  if(tx.id!==transactionId||tx.customer_id!==linked.customer_id||tx.subscription_id!==linked.subscription_id||tx.currency_code!=='USD'||tx.collection_mode!=='automatic')throw Error('live_payment_link_unavailable');
  const {current}=await readLiveCurrent(env,user,linked,transport);
  const update=tx.origin==='subscription_payment_method_change'&&tx.status==='ready'&&current.status==='active';
  const renewal=tx.origin==='subscription_recurring'&&tx.status==='past_due'&&current.status==='past_due';
  if(!update&&!renewal)throw Error('live_payment_link_unavailable');
  const latest=await identity(db,user);
  if(latest?.provider!==provider||latest.customer_id!==linked.customer_id||latest.subscription_id!==linked.subscription_id)throw Error('live_payment_link_unavailable');
  return {mode:'subscription',...checkoutResult(env,tx.id,linked.customer_id)};
}
export async function abandonLiveCheckout(env,user,transport=fetch){
  assertCheckoutEnabled(env);const db=env.AUTH_DB,{checkout,linked}=await checkoutState(db,user);
  if(!pendingCheckout(checkout,linked)||!id(checkout.transaction_id,'txn'))throw Error('live_checkout_unresolved');
  const path='/transactions/'+checkout.transaction_id;
  const verify=tx=>{if(tx.id!==checkout.transaction_id||!sameAttempt(tx,checkout,env)||tx.subscription_id!==null)throw Error('live_checkout_unresolved');};
  let tx=await liveProviderRequest(env,path,transport);verify(tx);
  if(tx.status!=='canceled'){
    if(!['draft','ready'].includes(tx.status))throw Error('live_checkout_unresolved');
    await liveProviderRequest(env,path,transport,{status:'canceled'},'PATCH');
    tx=await liveProviderRequest(env,path,transport);verify(tx);
    if(tx.status!=='canceled')throw Error('live_checkout_unresolved');
  }
  if((await deletePending(db,checkout)).meta.changes!==1)throw Error('live_checkout_unresolved');
  return {result:'canceled'};
}
const eventTypes=new Set(['transaction.completed','subscription.created','subscription.activated','subscription.updated','subscription.past_due','subscription.canceled','subscription.paused','subscription.resumed','subscription.trialing','adjustment.created','adjustment.updated']);
export async function enqueueLiveEvent(env,event){
  if(!id(event?.event_id,'evt')||typeof event.event_type!=='string')throw Error('live_invalid_event');
  if(!eventTypes.has(event.event_type))return false;
  if(!id(event.data?.id,event.event_type==='transaction.completed'?'txn':event.event_type.startsWith('adjustment.')?'adj':'sub'))throw Error('live_invalid_event');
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
  if(event.event_type.startsWith('adjustment.')){
    await reconcileLiveAdjustment(env,event,path=>liveProviderRequest(env,path,transport),async(user,link)=>{
      const result=await reconcilePaymentEvent(db,{...link,event_id:event.event_id},async()=>(await readLiveCurrent(env,user,link,transport)).current);
      if(!['applied','duplicate'].includes(result))throw Error('live_reconciliation_retry');
    });
    return;
  }
  if(event.event_type==='transaction.completed'){
    let reservation=await db.prepare('SELECT * FROM orna_paddle_live_checkout WHERE transaction_id=?').bind(event.resource_id).first();
    // A provider response can be lost before the transaction ID is saved.
    // Only inspect unknown transactions while a creation is unresolved.
    if(!reservation&&!await db.prepare('SELECT 1 FROM orna_paddle_live_checkout WHERE transaction_id IS NULL LIMIT 1').first())return;
    const tx=await liveProviderRequest(env,'/transactions/'+event.resource_id,transport);
    if(!reservation){
      if(tx.origin!=='api'||typeof tx.custom_data?.orna_live_attempt!=='string')return;
      reservation=await db.prepare('SELECT * FROM orna_paddle_live_checkout WHERE attempt_id=? AND transaction_id IS NULL').bind(tx.custom_data.orna_live_attempt).first();
      if(!reservation)return;
    }
    if(tx.id!==event.resource_id||!sameAttempt(tx,reservation,env)||tx.status!=='completed'||!id(tx.customer_id,'ctm')||!id(tx.subscription_id,'sub')||tx.subscription_id===reservation.replaces_subscription_id)throw Error('live_transaction_mismatch');
    await attachTransaction(db,reservation,tx.id);
    user=reservation.user_id;link={provider,customer_id:tx.customer_id,subscription_id:tx.subscription_id};
    normalizeLiveSubscription(await liveProviderRequest(env,'/subscriptions/'+link.subscription_id,transport),env,link,await db.prepare('SELECT * FROM orna_subscriptions WHERE user_id=?').bind(user).first());
    if(reservation.replaces_subscription_id){
      const existing=await identity(db,user);
      if(existing?.provider!==provider||existing.customer_id!==link.customer_id)throw Error('live_identity_conflict');
      if(existing.subscription_id!==link.subscription_id){
        if(existing.subscription_id!==reservation.replaces_subscription_id)throw Error('live_identity_conflict');
        const {current}=await readLiveCurrent(env,user,existing,transport);
        if(current.status!=='canceled')throw Error('live_identity_conflict');
        // Atomically replace only the terminal identity; increment generation
        // to fence older in-flight reads. Keep the canceled snapshot until
        // reconciliation verifies and publishes the new paid state.
        const replaced=await db.prepare(`UPDATE orna_payment_identities SET subscription_id=?,generation=generation+1,pending_event_id=NULL,reconcile_after_at=0,downgrade_effective_at=NULL
          WHERE user_id=? AND provider=? AND customer_id=? AND subscription_id=?
          AND EXISTS(SELECT 1 FROM orna_subscriptions WHERE user_id=? AND status='canceled')
          AND EXISTS(SELECT 1 FROM orna_paddle_live_checkout WHERE user_id=? AND attempt_id=? AND transaction_id=?)
          AND NOT EXISTS(SELECT 1 FROM orna_paddle_live_mutations WHERE user_id=?)`)
          .bind(link.subscription_id,user,provider,link.customer_id,reservation.replaces_subscription_id,user,user,reservation.attempt_id,tx.id,user).run();
        if(replaced.meta.changes!==1)throw Error('live_identity_conflict');
      }
    }else if(!await bindPaymentIdentity(db,user,link))throw Error('live_identity_conflict');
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

export async function scanLiveAdjustments(env,transport=fetch,now=Date.now()){
  if(!ready(env))return {queued:0,busy:false};
  return scanAdjustments(env,(path,withMeta=false)=>liveProviderRequest(env,path,transport,undefined,'GET',withMeta),event=>enqueueLiveEvent(env,event),now);
}
