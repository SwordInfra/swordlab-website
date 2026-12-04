import {commercializationEnabled,getEntitlements} from './billing.mjs';
import {liveConfiguration,readLivePrice} from './paddle-live.mjs';
import {liveProviderRequest,normalizeLiveSubscription,readLiveCurrent} from './paddle-live-checkout.mjs';
import {reconcilePaymentEvent} from './payment-reconciliation.mjs';
export const liveManagementPath='/api/products/orna/billing/v1/subscription/';
const provider='paddle_live';
const ready=env=>!!env.AUTH_DB&&liveConfiguration(env).ready;
const id=(value,prefix)=>typeof value==='string'&&value.startsWith(prefix+'_')&&/^[A-Za-z0-9_]{4,100}$/.test(value);
const enabled=env=>{if(!commercializationEnabled(env))throw Error('live_management_disabled');if(!ready(env))throw Error('live_configuration');};
async function bound(env,user){
  if(!ready(env))throw Error('live_configuration');
  const link=await env.AUTH_DB.prepare('SELECT provider,customer_id,subscription_id FROM orna_payment_identities WHERE user_id=? AND provider=?').bind(user,provider).first();
  if(!link||!id(link.customer_id,'ctm')||!id(link.subscription_id,'sub'))throw Error('live_identity_required');
  return link;
}
const readCurrent=readLiveCurrent;
export async function createLivePortal(env,user,transport=fetch){
  enabled(env);const link=await bound(env,user);
  // The provider must confirm ownership before issuing a temporary portal token.
  await readCurrent(env,user,link,transport);
  const session=await liveProviderRequest(env,'/customers/'+link.customer_id+'/portal-sessions',transport,{subscription_ids:[link.subscription_id]});
  let url;try{url=new URL(session.urls.general.overview);}catch{throw Error('live_portal_response');}
  if(session.customer_id!==link.customer_id||url.origin!=='https://customer-portal.paddle.com'||url.username||url.password||!url.searchParams.get('token'))throw Error('live_portal_response');
  return {url:url.href};
}
// All refreshes (manual, cron and webhook) share the generation fence and
// atomic entitlement/receipt publication. Only trusted current provider state
// may release an ambiguous cancellation reservation.
export async function syncLiveSubscription(env,user,transport=fetch,now=Date.now(),eventId='sync_'+crypto.randomUUID()){
  const link=await bound(env,user);let observed;
  const db=env.AUTH_DB;
  const result=await reconcilePaymentEvent(db,{...link,event_id:eventId},async()=>{
    observed=await readCurrent(env,user,link,transport);return observed.current;
  });
  if(!['applied','duplicate'].includes(result))throw Error('live_reconciliation_retry');
  if(result==='applied'&&(observed.current.cancel_at_period_end===1||observed.current.status==='canceled')){
    // A terminal subscription cannot be changed again. Clear even an
    // unresolved plan-change lock after the safety interval so resubscription
    // is not blocked indefinitely; never clear another subscription's lock.
    await db.prepare("DELETE FROM orna_paddle_live_mutations WHERE user_id=? AND (operation='cancel' OR ?='canceled') AND created_at<=? AND EXISTS(SELECT 1 FROM orna_payment_identities WHERE user_id=? AND provider=? AND subscription_id=? AND customer_id=?)")
      .bind(user,observed.current.status,now-120000,user,provider,link.subscription_id,link.customer_id).run();
  }
  if(result==='applied'&&observed.current.status==='active'&&observed.raw.scheduled_change===null){
    const version=Date.parse(observed.raw.updated_at);
    if(Number.isSafeInteger(version))await db.prepare("DELETE FROM orna_paddle_live_mutations WHERE user_id=? AND operation='resume' AND created_at<=? AND source_version<? AND EXISTS(SELECT 1 FROM orna_payment_identities WHERE user_id=? AND provider=? AND subscription_id=? AND customer_id=?)")
      .bind(user,now-120000,version,user,provider,link.subscription_id,link.customer_id).run();
  }
  if(result==='applied'){
    const pending=await db.prepare("SELECT * FROM orna_paddle_live_mutations WHERE user_id=? AND operation='change' AND created_at<=?").bind(user,now-120000).first();
    if(pending&&observed.current.plan===pending.target_plan&&Date.parse(observed.raw.updated_at)>pending.source_version){
      const remove=db.prepare('DELETE FROM orna_paddle_live_mutations WHERE user_id=? AND attempt_id=?').bind(user,pending.attempt_id);
      if(pending.target_plan==='pro')await db.batch([db.prepare('UPDATE orna_payment_identities SET downgrade_effective_at=NULL WHERE user_id=? AND EXISTS(SELECT 1 FROM orna_paddle_live_mutations WHERE user_id=? AND attempt_id=?)').bind(user,user,pending.attempt_id),remove]);
      else await remove.run();
    }
  }
  return getEntitlements(db,user);
}
export async function cancelLiveSubscription(env,user,transport=fetch){
  enabled(env);const link=await bound(env,user),db=env.AUTH_DB;
  const attempt=crypto.randomUUID();
  const lock=await db.prepare("INSERT INTO orna_paddle_live_mutations(user_id,attempt_id,operation,created_at) VALUES (?,?,'cancel',?) ON CONFLICT(user_id) DO NOTHING").bind(user,attempt,Date.now()).run();
  if(lock.meta.changes!==1)throw Error('live_mutation_pending');
  const release=()=>db.prepare('DELETE FROM orna_paddle_live_mutations WHERE user_id=? AND attempt_id=?').bind(user,attempt).run();
  let sent=false,accepted=false;
  try{
    const {raw,current}=await readCurrent(env,user,link,transport);
    if(current.status==='canceled'||current.cancel_at_period_end===1){const view=await syncLiveSubscription(env,user,transport);await release();return view;}
    if(raw.status!=='active'||raw.scheduled_change!==null||current.period_end_at-Date.now()<=30*60000)throw Error('live_cancel_unavailable');
    sent=true;
    const response=await liveProviderRequest(env,'/subscriptions/'+link.subscription_id+'/cancel',transport,{effective_from:'next_billing_period'});
    accepted=true;
    const confirmed=normalizeLiveSubscription(response,env,link,current);
    if(confirmed.status!=='active'||confirmed.cancel_at_period_end!==1)throw Error('live_cancel_unresolved');
    const view=await syncLiveSubscription(env,user,transport);
    if(!view.subscription?.cancel_at_period_end&&view.subscription?.status!=='canceled')throw Error('live_cancel_unresolved');
    await release();return view;
  }catch(e){if(!sent||(!accepted&&[400,401,403,404,422,429].includes(e.providerStatus)))await release();throw e;}
}
export async function resumeLiveSubscription(env,user,transport=fetch){
  enabled(env);const link=await bound(env,user),db=env.AUTH_DB,attempt=crypto.randomUUID();
  const lock=await db.prepare("INSERT INTO orna_paddle_live_mutations(user_id,attempt_id,operation,created_at) VALUES (?,?,'resume',?) ON CONFLICT(user_id) DO NOTHING").bind(user,attempt,Date.now()).run();
  if(lock.meta.changes!==1)throw Error('live_mutation_pending');
  const release=()=>db.prepare('DELETE FROM orna_paddle_live_mutations WHERE user_id=? AND attempt_id=?').bind(user,attempt).run();
  let sent=false,accepted=false;
  try{
    const {raw,current}=await readCurrent(env,user,link,transport);
    const now=Date.now(),version=Date.parse(raw.updated_at);
    if(raw.status!=='active'||current.period_start_at>now||current.period_end_at<=now)throw Error('live_resume_unavailable');
    if(raw.scheduled_change===null){
      const view=await syncLiveSubscription(env,user,transport);
      if(!view.subscription?.active||view.subscription.cancel_at_period_end)throw Error('live_resume_unresolved');
      await release();return view;
    }
    if(raw.scheduled_change?.action!=='cancel'||current.period_end_at-now<=30*60000||Date.parse(raw.scheduled_change.effective_at)!==current.period_end_at||!Number.isSafeInteger(version))throw Error('live_resume_unavailable');
    const stamped=await db.prepare("UPDATE orna_paddle_live_mutations SET source_version=? WHERE user_id=? AND attempt_id=?").bind(version,user,attempt).run();
    if(stamped.meta.changes!==1)throw Error('live_mutation_pending');
    sent=true;
    // Clear only the scheduled cancellation. No proration, new items or
    // new transaction; Paddle restores renewal of the existing subscription.
    const response=await liveProviderRequest(env,'/subscriptions/'+link.subscription_id,transport,{scheduled_change:null},'PATCH');
    accepted=true;
    const confirmed=normalizeLiveSubscription(response,env,link,current);
    if(confirmed.status!=='active'||response.scheduled_change!==null||confirmed.plan!==current.plan||confirmed.period_start_at!==current.period_start_at||confirmed.period_end_at!==current.period_end_at||!(Date.parse(response.updated_at)>version))throw Error('live_resume_unresolved');
    const view=await syncLiveSubscription(env,user,transport);
    if(!view.subscription?.active||view.subscription.cancel_at_period_end||view.subscription.period_start_at!==current.period_start_at||view.subscription.period_end_at!==current.period_end_at)throw Error('live_resume_unresolved');
    await release();return view;
  }catch(e){if(!sent||(!accepted&&[400,401,403,404,422,429].includes(e.providerStatus)))await release();throw e;}
}
// Hourly, bounded, read-only repair for missed notifications, independent of
// the purchase gate. Per-account lease prevents overlapping cron scans.
export async function reconcileLiveSubscriptions(env,transport=fetch,now=Date.now()){
  const result={checked:0,succeeded:0,failed:0};if(!ready(env))return result;
  const db=env.AUTH_DB;
  const {results:rows}=await db.prepare(`SELECT i.user_id,i.subscription_id,i.reconcile_after_at FROM orna_payment_identities i
    LEFT JOIN orna_subscriptions s ON s.user_id=i.user_id
    WHERE i.provider=? AND i.reconcile_after_at<=? AND (s.status IS NULL OR s.status<>'canceled' OR EXISTS(SELECT 1 FROM orna_paddle_live_mutations m WHERE m.user_id=i.user_id))
    ORDER BY i.reconcile_after_at,i.user_id LIMIT 12`).bind(provider,now).all();
  for(let i=0;i<rows.length;i+=3)await Promise.all(rows.slice(i,i+3).map(async row=>{
    const lease=now+600000;
    const claim=await db.prepare('UPDATE orna_payment_identities SET reconcile_after_at=? WHERE user_id=? AND provider=? AND subscription_id=? AND reconcile_after_at=?').bind(lease,row.user_id,provider,row.subscription_id,row.reconcile_after_at).run();
    if(claim.meta.changes!==1)return;result.checked++;
    try{await syncLiveSubscription(env,row.user_id,transport,now,'sync_'+row.subscription_id+'_'+now);result.succeeded++;}
    catch{result.failed++;}
    finally{await db.prepare('UPDATE orna_payment_identities SET reconcile_after_at=? WHERE user_id=? AND provider=? AND subscription_id=? AND reconcile_after_at=?').bind(now+55*60000,row.user_id,provider,row.subscription_id,lease).run();}
  }));
  return result;
}

const validVersion=value=>Number.isSafeInteger(value)&&value>=0;
const quoteKeys=['from','to','version','action','amount_cents','currency','effective_at'];
const sameQuote=(a,b)=>a&&Object.keys(a).length===quoteKeys.length&&quoteKeys.every(key=>a[key]===b[key]);
async function prepareChange(env,user,to,transport){
  enabled(env);if(!['plus','pro'].includes(to))throw Error('live_change_unavailable');
  const link=await bound(env,user),state=await readCurrent(env,user,link,transport),{raw,current,marker}=state;
  const version=Date.parse(raw.updated_at),now=Date.now();
  if(!validVersion(version)||current.status!=='active'||current.plan===to||raw.scheduled_change!==null||current.period_start_at>now||current.period_end_at-now<=30*60000)throw Error('live_change_unavailable');
  const target=await readLivePrice(env,to,transport),downgrade=to==='plus';
  const undo=to==='pro'&&Number.isSafeInteger(marker)&&current.period_start_at<marker&&now<marker&&marker<=current.period_end_at;
  const noBill=downgrade||undo,body={items:[{price_id:target,quantity:1}],proration_billing_mode:noBill?'do_not_bill':'prorated_immediately',on_payment_failure:'prevent_change'};
  const preview=await liveProviderRequest(env,'/subscriptions/'+link.subscription_id+'/preview',transport,body,'PATCH');
  let projected;try{if(preview.id!==undefined&&preview.id!==link.subscription_id)throw Error();projected=normalizeLiveSubscription({...preview,id:link.subscription_id},env,link,current);}catch{throw Error('live_preview_response');}
  const summary=preview.update_summary?.result,amount=typeof summary?.amount==='string'&&/^\d{1,12}$/.test(summary.amount)?Number(summary.amount):NaN;
  if(projected.plan!==to||projected.status!=='active')throw Error('live_preview_response');
  if(noBill){if(preview.immediate_transaction!==null||(preview.update_summary!==null&&(summary?.currency_code!=='USD'||amount!==0)))throw Error('live_preview_response');}
  else if(summary?.currency_code!=='USD'||summary.action!=='charge'||!Number.isSafeInteger(amount))throw Error('live_preview_response');
  return {link,body,marker,quote:{from:current.plan,to,version,action:noBill?'none':'charge',amount_cents:noBill?0:amount,currency:'USD',effective_at:downgrade?current.period_end_at:null}};
}
export async function previewLivePlanChange(env,user,to,transport=fetch){return (await prepareChange(env,user,to,transport)).quote;}
export async function applyLivePlanChange(env,user,quote,transport=fetch){
  enabled(env);if(!quote||!['plus','pro'].includes(quote.to)||!validVersion(quote.version))throw Error('live_quote_changed');
  const link=await bound(env,user),db=env.AUTH_DB,attempt=crypto.randomUUID();
  const lock=await db.prepare("INSERT INTO orna_paddle_live_mutations(user_id,attempt_id,operation,target_plan,source_version,created_at) VALUES (?,?,'change',?,?,?) ON CONFLICT(user_id) DO NOTHING").bind(user,attempt,quote.to,quote.version,Date.now()).run();
  if(lock.meta.changes!==1)throw Error('live_mutation_pending');
  const release=()=>db.prepare('DELETE FROM orna_paddle_live_mutations WHERE user_id=? AND attempt_id=?').bind(user,attempt);
  let sent=false,accepted=false,marked=false,oldMarker=null;
  const markerWrite=value=>db.prepare('UPDATE orna_payment_identities SET downgrade_effective_at=? WHERE user_id=? AND provider=? AND subscription_id=? AND EXISTS(SELECT 1 FROM orna_paddle_live_mutations WHERE user_id=? AND attempt_id=?)').bind(value,user,provider,link.subscription_id,user,attempt);
  try{
    const prepared=await prepareChange(env,user,quote.to,transport);
    if(prepared.link.subscription_id!==link.subscription_id||prepared.link.customer_id!==link.customer_id||!sameQuote(quote,prepared.quote))throw Error('live_quote_changed');
    oldMarker=prepared.marker;
    if(quote.to==='plus'){
      if((await markerWrite(quote.effective_at).run()).meta.changes!==1)throw Error('live_quote_changed');marked=true;
    }
    // Marker is durable before the provider mutation, so an early webhook
    // cannot revoke already-paid Pro. Ambiguous results keep the reservation.
    sent=true;
    const updated=await liveProviderRequest(env,'/subscriptions/'+link.subscription_id,transport,prepared.body,'PATCH');
    accepted=true;
    const confirmed=normalizeLiveSubscription(updated,env,link,null);
    if(confirmed.plan!==quote.to||confirmed.status!=='active'||!(Date.parse(updated.updated_at)>quote.version))throw Error('live_change_unresolved');
    const view=await syncLiveSubscription(env,user,transport);
    const saved=await db.prepare('SELECT plan,status FROM orna_subscriptions WHERE user_id=?').bind(user).first();
    if(saved?.plan!==quote.to||saved.status!=='active')throw Error('live_change_unresolved');
    if(quote.to==='pro')await db.batch([markerWrite(null),release()]);else await release().run();
    return view;
  }catch(e){
    if(!sent||(!accepted&&[400,401,403,404,422,429].includes(e.providerStatus))){
      if(marked)await db.batch([markerWrite(oldMarker),release()]);else await release().run();
    }
    throw e;
  }
}
