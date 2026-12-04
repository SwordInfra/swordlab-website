// Paddle sandbox only; this module never writes real subscription or trial state.
import {plans} from './billing.mjs';

export const paddleSandboxBase='/admin/orna/preview/paddle/';
export const paddleSandboxWebhook='/api/orna/sandbox/paddle/webhook';
const origin='https://swordlab.dev';
const api='https://sandbox-api.paddle.com';
const headers={'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const json=(body,status=200)=>Response.json(body,{status,headers});
const error=(status,code)=>json({error:code},status);
const id=(value,prefix)=>typeof value==='string'&&value.startsWith(prefix+'_')&&/^[A-Za-z0-9_]{4,100}$/.test(value);
const validKey=env=>typeof env.PADDLE_SANDBOX_API_KEY==='string'&&env.PADDLE_SANDBOX_API_KEY.startsWith('pdl_sdbx_apikey_');
const validToken=env=>typeof env.PADDLE_SANDBOX_CLIENT_TOKEN==='string'&&/^test_[A-Za-z0-9_-]+$/.test(env.PADDLE_SANDBOX_CLIENT_TOKEN);
const priceIds=env=>({plus:env.PADDLE_SANDBOX_PLUS_PRICE_ID,pro:env.PADDLE_SANDBOX_PRO_PRICE_ID});
const validPrices=env=>{const p=priceIds(env);return id(p.plus,'pri')&&id(p.pro,'pri')&&p.plus!==p.pro;};
const validSecret=env=>typeof env.PADDLE_SANDBOX_WEBHOOK_SECRET==='string'&&env.PADDLE_SANDBOX_WEBHOOK_SECRET.length>=16;
const configured=env=>validKey(env)&&validToken(env)&&validPrices(env)&&validSecret(env);
const encoder=new TextEncoder();

// Report only stable, locally-defined error codes. Provider error details,
// request IDs, URLs, keys and payloads must not reach the browser or logs.
async function paddle(env,path,method='GET',body,transport=fetch,includeMeta=false){
  if(!validKey(env))throw Error('sandbox_configuration');
  const priceRequest=path.startsWith('/prices/');
  let response;
  try{
    response=await transport(api+path,{method,redirect:'manual',headers:{Authorization:'Bearer '+env.PADDLE_SANDBOX_API_KEY,'Content-Type':'application/json','Paddle-Version':'1'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(method==='PATCH'&&/^\/subscriptions\/sub_[A-Za-z0-9_]+$/.test(path)?60000:15000)});
  }catch(e){throw Error(['TimeoutError','AbortError'].includes(e?.name)?'sandbox_provider_timeout':'sandbox_provider_network_error');}
  // Cloudflare Workers before 2026-12-22 reject redirect:error before sending
  // a request. Manual mode is portable and must never forward the bearer key.
  if([301,302,303,307,308].includes(response.status))throw Error('sandbox_provider_unexpected_redirect');
  if(!response.ok){
    let code;try{code=(await response.json()).error?.code;}catch{}
    const reject=message=>{const failure=Error(message);failure.providerStatus=response.status;throw failure;};
    if(code==='invalid_token'||code==='authentication_missing'||code==='authentication_malformed'||response.status===401)reject('sandbox_api_key_rejected');
    if(response.status===403)reject(priceRequest?'sandbox_price_permission_denied':path.startsWith('/customers/')?'sandbox_portal_permission_denied':path.startsWith('/subscriptions/')?'sandbox_subscription_permission_denied':'sandbox_transaction_permission_denied');
    if(response.status===404&&priceRequest)throw Error('sandbox_price_not_found');
    if(response.status===429)reject('sandbox_provider_rate_limited');
    // Only explicit, documented pre-creation validation failures permit
    // releasing the reservation. Other errors remain ambiguous.
    const rejectedCodes={
      transaction_default_checkout_url_not_set:'sandbox_default_payment_link_missing',
      transaction_checkout_url_domain_is_not_approved:'sandbox_checkout_domain_not_approved',
      transaction_creation_blocked:'sandbox_transaction_creation_blocked',
      transaction_item_quantity_out_of_range:'sandbox_transaction_quantity_invalid',
      transaction_price_not_found:'sandbox_transaction_price_invalid',
      transaction_product_not_found:'sandbox_transaction_price_invalid',
      invalid_field:'sandbox_transaction_invalid_field',
      product_tax_category_not_approved:'sandbox_product_tax_category_not_approved',
      transaction_payout_account_required:'sandbox_payout_account_required'
    };
    const mapped=Object.hasOwn(rejectedCodes,code)?rejectedCodes[code]:null;
    if(mapped){
      const failure=Error(mapped);
      failure.providerStatus=response.status;
      failure.definitiveRejection=method==='POST'&&path==='/transactions'&&response.status===400;
      throw failure;
    }
    if(response.status>=500)reject('sandbox_provider_unavailable');
    reject('sandbox_provider_request_rejected');
  }
  let result;try{result=await response.json();}catch{throw Error('sandbox_provider_response');}
  if(!result?.data||typeof result.data!=='object')throw Error('sandbox_provider_response');
  return includeMeta?result:result.data;
}
const diagnosticErrors=new Set(['sandbox_configuration','sandbox_api_key_rejected','sandbox_price_permission_denied','sandbox_transaction_permission_denied','sandbox_price_not_found','sandbox_provider_rate_limited','sandbox_default_payment_link_missing','sandbox_provider_unavailable','sandbox_provider_timeout','sandbox_provider_network_error','sandbox_provider_unexpected_redirect','sandbox_provider_response','sandbox_provider_request_rejected','sandbox_price_mismatch','existing_checkout','checkout_creation_unresolved','sandbox_checkout_domain_not_approved','sandbox_transaction_creation_blocked','sandbox_transaction_quantity_invalid','sandbox_transaction_price_invalid','sandbox_transaction_invalid_field','sandbox_product_tax_category_not_approved','sandbox_payout_account_required','sandbox_recovery_too_early','sandbox_recovery_unresolved','sandbox_subscription_required','sandbox_change_not_available','sandbox_quote_changed','sandbox_change_pending','sandbox_portal_response','sandbox_portal_permission_denied','sandbox_subscription_permission_denied','sandbox_change_unresolved','sandbox_subscription_mismatch','sandbox_items_mismatch','sandbox_subscription_state','sandbox_subscription_period','sandbox_preview_response']);
const diagnosticCode=e=>diagnosticErrors.has(e?.message)?e.message:'sandbox_checkout_unavailable';
async function validatePrice(env,plan,transport){
  const price=priceIds(env)[plan];
  const catalog=await paddle(env,'/prices/'+price,'GET',undefined,transport);
  if(catalog.id!==price||catalog.status!=='active'||catalog.unit_price?.currency_code!=='USD'||catalog.unit_price?.amount!==String(plans[plan].monthly_price_usd_cents)||catalog.billing_cycle?.interval!=='month'||catalog.billing_cycle?.frequency!==1||catalog.trial_period!==null)throw Error('sandbox_price_mismatch');
  return price;
}
export async function checkSandboxCatalog(env,transport=fetch){
  const entries=await Promise.all(['plus','pro'].map(async plan=>{
    try{if(!configured(env))throw Error('sandbox_configuration');await validatePrice(env,plan,transport);return [plan,{ok:true}];}
    catch(e){return [plan,{ok:false,error:diagnosticCode(e)}];}
  }));
  return Object.fromEntries(entries);
}
function pendingDowngrade(row,now=Date.now()){return row.plan==='plus'&&Number.isSafeInteger(row.period_start_at)&&Number.isSafeInteger(row.downgrade_effective_at)&&row.period_start_at<row.downgrade_effective_at&&now<row.downgrade_effective_at;}
function view(row){
  if(!row)return null;
  const pending=pendingDowngrade(row);
  return {requested_plan:row.requested_plan,transaction_id:row.transaction_id,status:row.status,plan:row.plan,period_end_at:row.period_end_at,cancel_at_period_end:!!row.cancel_at_period_end,
    pending_plan:pending?'plus':null,pending_effective_at:pending?row.downgrade_effective_at:null,
    effective_plan:row.status==='active'&&row.period_start_at<=Date.now()&&Date.now()<row.period_end_at?(pending?'pro':row.plan):'free'};
}
const readCheckout=(env,userId)=>env.AUTH_DB.prepare('SELECT * FROM orna_paddle_sandbox_checkout WHERE user_id=?').bind(userId).first();
export async function sandboxStatus(env,userId){
  return {environment:'sandbox',ready:configured(env),configuration:{api_key:validKey(env),client_token:validToken(env),prices:validPrices(env),webhook_secret:validSecret(env)},checkout:view(await readCheckout(env,userId))};
}
export async function createSandboxCheckout(env,userId,plan,transport=fetch){
  if(!configured(env))throw Error('sandbox_configuration');
  if(!['plus','pro'].includes(plan))throw Error('invalid_plan');
  let existing=await readCheckout(env,userId);
  if(existing){
    if(existing.requested_plan!==plan||existing.subscription_id)throw Error('existing_checkout');
    if(!existing.transaction_id)throw Error('checkout_creation_unresolved');
    return {transaction_id:existing.transaction_id};
  }
  const price=await validatePrice(env,plan,transport);
  const attempt=crypto.randomUUID();
  const reservation=await env.AUTH_DB.prepare(`INSERT INTO orna_paddle_sandbox_checkout(user_id,attempt_id,requested_plan,created_at)
    SELECT id,?,?,? FROM user WHERE id=? AND emailVerified=1 ON CONFLICT(user_id) DO NOTHING`).bind(attempt,plan,Date.now(),userId).run();
  if(reservation.meta.changes!==1)throw Error('existing_checkout');
  // A timeout is ambiguous: retain the reservation for administrator review.
  // Never issue a second transaction automatically after an uncertain creation.
  let transaction;
  try{
    // Inherit the configured Sandbox default payment link. A per-transaction
    // checkout.url override is subject to approved-domain validation.
    transaction=await paddle(env,'/transactions','POST',{items:[{price_id:price,quantity:1}],collection_mode:'automatic',currency_code:'USD',custom_data:{orna_sandbox_attempt:attempt}},transport);
  }catch(e){
    if(e.definitiveRejection===true)await env.AUTH_DB.prepare("DELETE FROM orna_paddle_sandbox_checkout WHERE user_id=? AND attempt_id=? AND status='creating' AND transaction_id IS NULL").bind(userId,attempt).run();
    throw e;
  }
  if(!id(transaction.id,'txn'))throw Error('sandbox_provider_response');
  const saved=await env.AUTH_DB.prepare("UPDATE orna_paddle_sandbox_checkout SET transaction_id=?,status='awaiting_payment' WHERE user_id=? AND attempt_id=? AND transaction_id IS NULL").bind(transaction.id,userId,attempt).run();
  if(saved.meta.changes!==1)throw Error('checkout_creation_unresolved');
  return {transaction_id:transaction.id};
}
// Explicit, administrator-initiated Sandbox recovery only. No new provider
// transaction is created here. Search the provider for the opaque attempt ID;
// keep the reservation if the query is incomplete or any match is ambiguous.
export async function recoverSandboxCheckout(env,userId,transport=fetch){
  if(!configured(env))throw Error('sandbox_configuration');
  const row=await readCheckout(env,userId);
  if(!row||row.status!=='creating'||row.transaction_id!==null||row.subscription_id!==null)throw Error('sandbox_recovery_unresolved');
  if(Date.now()-row.created_at<120000)throw Error('sandbox_recovery_too_early');
  const params=new URLSearchParams({'created_at[GTE]':new Date(row.created_at-60000).toISOString(),origin:'api',order_by:'id[ASC]',per_page:'30'});
  let match=null,complete=false;
  const seen=new Set();
  for(let page=0;page<5;page++){
    const result=await paddle(env,'/transactions?'+params.toString(),'GET',undefined,transport,true);
    if(!Array.isArray(result.data)||typeof result.meta?.pagination?.has_more!=='boolean')throw Error('sandbox_recovery_unresolved');
    for(const tx of result.data){
      if(tx.custom_data?.orna_sandbox_attempt!==row.attempt_id)continue;
      if(match)throw Error('sandbox_recovery_unresolved');
      match=tx;
    }
    if(!result.meta.pagination.has_more){complete=true;break;}
    const last=result.data.at(-1)?.id;
    if(!id(last,'txn')||seen.has(last))throw Error('sandbox_recovery_unresolved');
    seen.add(last);params.set('after',last);
  }
  if(!complete)throw Error('sandbox_recovery_unresolved');
  if(match){
    if(!id(match.id,'txn')||!['draft','ready'].includes(match.status)||match.subscription_id!==null||match.currency_code!=='USD'||match.collection_mode!=='automatic'||!Array.isArray(match.items)||match.items.length!==1||match.items[0].price?.id!==priceIds(env)[row.requested_plan]||match.items[0].quantity!==1)throw Error('sandbox_recovery_unresolved');
    const saved=await env.AUTH_DB.prepare("UPDATE orna_paddle_sandbox_checkout SET transaction_id=?,status='awaiting_payment' WHERE user_id=? AND attempt_id=? AND status='creating' AND transaction_id IS NULL").bind(match.id,userId,row.attempt_id).run();
    if(saved.meta.changes!==1)throw Error('sandbox_recovery_unresolved');
    return {result:'recovered'};
  }
  const removed=await env.AUTH_DB.prepare("DELETE FROM orna_paddle_sandbox_checkout WHERE user_id=? AND attempt_id=? AND status='creating' AND transaction_id IS NULL").bind(userId,row.attempt_id).run();
  if(removed.meta.changes!==1)throw Error('sandbox_recovery_unresolved');
  return {result:'cleared'};
}
export async function verifyPaddleSignature(raw,header,secret,now=Date.now()){
  if(!header||header.length>4096||!secret)return false;
  const parts=header.split(';').map(p=>p.trim());
  const timestamps=parts.filter(p=>p.startsWith('ts=')).map(p=>p.slice(3));
  if(timestamps.length!==1||!/^\d{1,12}$/.test(timestamps[0]))return false;
  const ts=timestamps[0],seconds=Number(ts);
  if(Math.abs(Math.floor(now/1000)-seconds)>300)return false;
  const sigs=parts.filter(p=>p.startsWith('h1=')).map(p=>p.slice(3)).filter(p=>/^[0-9a-f]{64}$/i.test(p));
  if(!sigs.length||sigs.length>8)return false;
  const prefix=encoder.encode(ts+':'),message=new Uint8Array(prefix.length+raw.length);
  message.set(prefix);message.set(raw,prefix.length);
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  for(const sig of sigs){
    const bytes=Uint8Array.from(sig.match(/../g),x=>parseInt(x,16));
    if(await crypto.subtle.verify('HMAC',key,bytes,message))return true;
  }
  return false;
}
async function boundedBody(request,max){
  const reader=request.body?.getReader();
  if(!reader)throw Error('body_required');
  const chunks=[];let length=0;
  while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>max){await reader.cancel();throw Error('body_too_large');}chunks.push(value);}
  const result=new Uint8Array(length);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}return result;
}
const events=new Set(['transaction.completed','subscription.created','subscription.activated','subscription.updated','subscription.past_due','subscription.canceled','subscription.paused','subscription.resumed','subscription.trialing']);
function normalizeSubscription(sub,env,subscriptionId,customerId){
  if(sub.id!==subscriptionId||sub.customer_id!==customerId||sub.currency_code!=='USD'||sub.collection_mode!=='automatic')throw Error('sandbox_subscription_mismatch');
  if(!Array.isArray(sub.items)||sub.items.length!==1||sub.items[0].quantity!==1)throw Error('sandbox_items_mismatch');
  const plan=Object.keys(priceIds(env)).find(p=>priceIds(env)[p]===sub.items[0].price?.id);
  if(!plan||!['active','past_due','canceled','paused','trialing'].includes(sub.status))throw Error('sandbox_subscription_state');
  const updated=Date.parse(sub.updated_at),start=sub.current_billing_period?Date.parse(sub.current_billing_period.starts_at):null,end=sub.current_billing_period?Date.parse(sub.current_billing_period.ends_at):null;
  if(!Number.isSafeInteger(updated)||updated<0||(sub.current_billing_period&&(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start))||(sub.status==='active'&&start===null))throw Error('sandbox_subscription_period');
  return {plan,status:sub.status,updated,start,end,cancel:sub.scheduled_change?.action==='cancel'?1:0};
}
// Management only for the already-bound sandbox identity. Never accept
// customer, subscription, price IDs or payment amounts from a caller.
async function boundSandboxSubscription(env,userId,transport){
  if(!configured(env))throw Error('sandbox_configuration');
  const row=await readCheckout(env,userId);
  if(!row||!id(row.customer_id,'ctm')||!id(row.subscription_id,'sub'))throw Error('sandbox_subscription_required');
  const path='/subscriptions/'+row.subscription_id;
  const raw=await paddle(env,path,'GET',undefined,transport);
  const sub=normalizeSubscription(raw,env,row.subscription_id,row.customer_id);
  return {row,path,raw,sub};
}
async function saveSandboxSnapshot(env,row,sub){
  await env.AUTH_DB.prepare(`UPDATE orna_paddle_sandbox_checkout SET plan=?,status=?,period_start_at=?,period_end_at=?,provider_updated_at=?,cancel_at_period_end=?
    WHERE user_id=? AND attempt_id=? AND subscription_id=? AND customer_id=? AND (provider_updated_at IS NULL OR provider_updated_at<?)`)
    .bind(sub.plan,sub.status,sub.start,sub.end,sub.updated,sub.cancel,row.user_id,row.attempt_id,row.subscription_id,row.customer_id,sub.updated).run();
  return await readCheckout(env,row.user_id);
}
export async function syncSandboxSubscription(env,userId,transport=fetch){
  const {row,sub}=await boundSandboxSubscription(env,userId,transport);
  const saved=await saveSandboxSnapshot(env,row,sub);
  // A lost PATCH response can be resolved only by observing a newer,
  // authoritative provider snapshot with the intended plan.
  // Leave a safety window longer than the mutation timeout to avoid clearing
  // another request that is still in flight.
  if(saved?.plan===sub.plan&&saved.provider_updated_at===sub.updated){
    await env.AUTH_DB.prepare('DELETE FROM orna_paddle_sandbox_changes WHERE user_id=? AND target_plan=? AND source_version<? AND created_at<=?').bind(userId,sub.plan,sub.updated,Date.now()-120000).run();
  }
  return view(saved);
}
// Hourly, bounded read-only reconciliation of already-bound Sandbox
// subscriptions. The provider remains authoritative; no simulated event
// payload or local time alone extends paid access. The due-time lease
// prevents overlapping scheduled runs from fetching the same account.
export async function reconcileSandboxSubscriptions(env,transport=fetch,now=Date.now()){
  const result={checked:0,succeeded:0,failed:0};
  if(!configured(env)||!env.AUTH_DB)return result;
  const db=env.AUTH_DB;
  const eligible="subscription_id IS NOT NULL AND status IN ('active','past_due','paused','trialing')";
  const {results:rows}=await db.prepare('SELECT user_id,attempt_id,reconcile_after_at FROM orna_paddle_sandbox_checkout WHERE '+eligible+' AND reconcile_after_at<=? ORDER BY reconcile_after_at,user_id LIMIT 12').bind(now).all();
  const leaseUntil=now+10*60000,nextRun=now+55*60000; // hourly cron, allow modest scheduling jitter
  for(let i=0;i<rows.length;i+=3){
    await Promise.all(rows.slice(i,i+3).map(async row=>{
      const lease=await db.prepare('UPDATE orna_paddle_sandbox_checkout SET reconcile_after_at=? WHERE user_id=? AND attempt_id=? AND reconcile_after_at=? AND '+eligible)
        .bind(leaseUntil,row.user_id,row.attempt_id,row.reconcile_after_at).run();
      if(lease.meta.changes!==1)return;
      result.checked++;
      try{
        await syncSandboxSubscription(env,row.user_id,transport);
        result.succeeded++;
      }catch{
        // Retain the previous validated state; expiry still fails closed.
        // A failed account must not block reconciliation of other accounts.
        result.failed++;
      }finally{
        await db.prepare('UPDATE orna_paddle_sandbox_checkout SET reconcile_after_at=? WHERE user_id=? AND attempt_id=? AND reconcile_after_at=?')
          .bind(nextRun,row.user_id,row.attempt_id,leaseUntil).run();
      }
    }));
  }
  return result;
}
export async function createSandboxPortal(env,userId,transport=fetch){
  const {row}=await boundSandboxSubscription(env,userId,transport);
  const session=await paddle(env,'/customers/'+row.customer_id+'/portal-sessions','POST',{subscription_ids:[row.subscription_id]},transport);
  let url;
  try{url=new URL(session.urls.general.overview);}catch{throw Error('sandbox_portal_response');}
  if(session.customer_id!==row.customer_id||url.origin!=='https://sandbox-customer-portal.paddle.com'||url.username||url.password||!url.searchParams.get('token'))throw Error('sandbox_portal_response');
  // Temporary authenticated URL, returned to the owner only; never cached.
  return {url:url.href};
}
function changeBody(env,to,noBill){
  return {items:[{price_id:priceIds(env)[to],quantity:1}],proration_billing_mode:noBill?'do_not_bill':'prorated_immediately',on_payment_failure:'prevent_change'};
}
async function quoteSandboxChange(env,userId,to,transport){
  if(!['plus','pro'].includes(to))throw Error('sandbox_change_not_available');
  const bound=await boundSandboxSubscription(env,userId,transport);
  const {row,path,raw,sub}=bound;
  if(sub.status!=='active'||sub.plan===to||raw.scheduled_change!==null||sub.start>Date.now()||sub.end-Date.now()<=30*60000)throw Error('sandbox_change_not_available');
  if(row.provider_updated_at>sub.updated)throw Error('sandbox_quote_changed');
  await validatePrice(env,to,transport);
  const downgrade=to==='plus';
  const undo=to==='pro'&&pendingDowngrade({...row,plan:sub.plan,period_start_at:sub.start});
  const noBill=downgrade||undo;
  const body=changeBody(env,to,noBill);
  const preview=await paddle(env,path+'/preview','PATCH',body,transport);
  // The preview response is not a persisted Subscription entity: Paddle
  // omits its top-level id. The requested subscription was already bound and
  // verified by GET. Never accept an explicit conflicting id or customer.
  // Only this read-only projection can use the trusted requested id.
  let projected;
  try{
    if(preview.id!==undefined&&preview.id!==row.subscription_id)throw Error();
    projected=normalizeSubscription({...preview,id:row.subscription_id},env,row.subscription_id,row.customer_id);
  }catch{throw Error('sandbox_preview_response');}
  const summary=preview.update_summary?.result;
  const amount=typeof summary?.amount==='string'&&/^-?\d{1,12}$/.test(summary.amount)?Math.abs(Number(summary.amount)):NaN;
  if(projected.plan!==to||projected.status!=='active')throw Error('sandbox_preview_response');
  if(noBill){
    // No immediate transaction or nonzero proration is permitted.
    if(preview.immediate_transaction!==null||(preview.update_summary!==null&&(summary?.currency_code!=='USD'||amount!==0)))throw Error('sandbox_preview_response');
  }else if(summary?.currency_code!=='USD'||summary.action!=='charge'||!Number.isSafeInteger(amount))throw Error('sandbox_preview_response');
  return {bound,body,quote:{from:sub.plan,to,version:sub.updated,action:noBill?'none':summary.action,amount_cents:noBill?0:amount,currency:'USD',effective_at:downgrade?sub.end:null}};
}
export async function previewSandboxPlanChange(env,userId,to,transport=fetch){
  return (await quoteSandboxChange(env,userId,to,transport)).quote;
}
function sameQuote(a,b){
  return !!a&&Object.keys(a).length===7&&['from','to','version','action','amount_cents','currency','effective_at'].every(k=>a[k]===b[k]);
}
export async function applySandboxPlanChange(env,userId,quote,transport=fetch){
  if(!quote||!['plus','pro'].includes(quote.to)||!Number.isSafeInteger(quote.version))throw Error('sandbox_quote_changed');
  if(!configured(env))throw Error('sandbox_configuration');
  const row=await readCheckout(env,userId);
  if(!row||!id(row.subscription_id,'sub')||!id(row.customer_id,'ctm'))throw Error('sandbox_subscription_required');
  const attempt=crypto.randomUUID();
  const db=env.AUTH_DB;
  const lock=await db.prepare('INSERT INTO orna_paddle_sandbox_changes(user_id,attempt_id,target_plan,source_version,created_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO NOTHING').bind(userId,attempt,quote.to,quote.version,Date.now()).run();
  if(lock.meta.changes!==1)throw Error('sandbox_change_pending');
  const release=()=>db.prepare('DELETE FROM orna_paddle_sandbox_changes WHERE user_id=? AND attempt_id=?').bind(userId,attempt).run();
  let mutationSent=false,markerWritten=false;
  const oldMarker=row.downgrade_effective_at??null;
  try{
    const prepared=await quoteSandboxChange(env,userId,quote.to,transport);
    if(!sameQuote(quote,prepared.quote))throw Error('sandbox_quote_changed');
    if(quote.to==='plus'){
      // Persist the paid entitlement boundary before Paddle can emit the
      // subscription.updated webhook. The per-account mutation fence is held.
      const marked=await db.prepare(`UPDATE orna_paddle_sandbox_checkout SET downgrade_effective_at=?
        WHERE user_id=? AND subscription_id=? AND provider_updated_at<=?
        AND EXISTS(SELECT 1 FROM orna_paddle_sandbox_changes WHERE user_id=? AND attempt_id=?)`)
        .bind(quote.effective_at,userId,row.subscription_id,quote.version,userId,attempt).run();
      if(marked.meta.changes!==1)throw Error('sandbox_quote_changed');
      markerWritten=true;
    }
    mutationSent=true;
    const result=await paddle(env,prepared.bound.path,'PATCH',prepared.body,transport);
    const sub=normalizeSubscription(result,env,row.subscription_id,row.customer_id);
    if(sub.plan!==quote.to||sub.status!=='active'||sub.updated<=quote.version)throw Error('sandbox_change_unresolved');
    const saved=await saveSandboxSnapshot(env,row,sub);
    if(saved?.plan!==quote.to||saved.status!=='active'||saved.provider_updated_at<sub.updated)throw Error('sandbox_change_unresolved');
    if(quote.to==='pro')await db.prepare('UPDATE orna_paddle_sandbox_checkout SET downgrade_effective_at=NULL WHERE user_id=? AND plan=? AND provider_updated_at=?').bind(userId,'pro',saved.provider_updated_at).run();
    await release();
    return view(await readCheckout(env,userId));
  }catch(e){
    // Explicit client error responses (except conflict) do not apply this
    // update; uncertain network/server failures keep the mutation fence.
    if(!mutationSent||[400,401,403,404,422,429].includes(e.providerStatus)){
      if(markerWritten)await db.prepare('UPDATE orna_paddle_sandbox_checkout SET downgrade_effective_at=? WHERE user_id=? AND downgrade_effective_at=? AND plan=?').bind(oldMarker,userId,quote.effective_at,'pro').run();
      await release();
    }
    throw e;
  }
}
export async function processSandboxWebhook(request,env,transport=fetch){
  if(new URL(request.url).origin!==origin)return error(403,'invalid_origin');
  if(request.method!=='POST')return error(405,'method_not_allowed');
  if(!configured(env)||!env.AUTH_DB)return error(503,'sandbox_configuration');
  let raw;try{raw=await boundedBody(request,256*1024);}catch{return error(400,'invalid_body');}
  if(!await verifyPaddleSignature(raw,request.headers.get('Paddle-Signature'),env.PADDLE_SANDBOX_WEBHOOK_SECRET))return error(401,'invalid_signature');
  let event;try{event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return error(400,'invalid_body');}
  if(!id(event?.event_id,'evt')||!event.data||typeof event.event_type!=='string')return error(400,'invalid_event');
  if(!events.has(event.event_type))return json({ok:true,ignored:true});
  const db=env.AUTH_DB;
  try{
    if(await db.prepare('SELECT 1 FROM orna_paddle_sandbox_events WHERE event_id=?').bind(event.event_id).first())return json({ok:true,duplicate:true});
    let checkout,subscriptionId,customerId;
    if(event.event_type==='transaction.completed'){
      if(!id(event.data.id,'txn'))return error(400,'invalid_event');
      checkout=await db.prepare('SELECT * FROM orna_paddle_sandbox_checkout WHERE transaction_id=?').bind(event.data.id).first();
      if(!checkout)return json({ok:true,ignored:true});
      // Initial binding is based on the stored server-created transaction,
      // not the event's custom data or a customer-supplied account ID.
      const tx=await paddle(env,'/transactions/'+event.data.id,'GET',undefined,transport);
      if(tx.id!==checkout.transaction_id||tx.status!=='completed'||tx.collection_mode!=='automatic'||tx.currency_code!=='USD'||tx.custom_data?.orna_sandbox_attempt!==checkout.attempt_id||!Array.isArray(tx.items)||tx.items.length!==1||tx.items[0].price?.id!==priceIds(env)[checkout.requested_plan]||tx.items[0].quantity!==1||!id(tx.customer_id,'ctm')||!id(tx.subscription_id,'sub'))throw Error('sandbox_transaction_mismatch');
      subscriptionId=tx.subscription_id;customerId=tx.customer_id;
    }else{
      if(!id(event.data.id,'sub'))return error(400,'invalid_event');
      checkout=await db.prepare('SELECT * FROM orna_paddle_sandbox_checkout WHERE subscription_id=?').bind(event.data.id).first();
      // subscription.created may arrive before transaction.completed. The
      // latter reads current provider state, so early events cannot grant access.
      if(!checkout)return json({ok:true,ignored:true});
      subscriptionId=checkout.subscription_id;customerId=checkout.customer_id;
    }
    if(checkout.subscription_id&&checkout.subscription_id!==subscriptionId||checkout.customer_id&&checkout.customer_id!==customerId)throw Error('sandbox_identity_mismatch');
    const sub=normalizeSubscription(await paddle(env,'/subscriptions/'+subscriptionId,'GET',undefined,transport),env,subscriptionId,customerId);
    // Atomic snapshot + receipt. Provider update time fences off older
    // concurrent reads; a duplicate receipt is harmless.
    await db.batch([
      db.prepare(`UPDATE orna_paddle_sandbox_checkout SET subscription_id=?,customer_id=?,plan=?,status=?,period_start_at=?,period_end_at=?,provider_updated_at=?,cancel_at_period_end=?
        WHERE user_id=? AND attempt_id=? AND (subscription_id IS NULL OR subscription_id=?) AND (customer_id IS NULL OR customer_id=?)
        AND (provider_updated_at IS NULL OR provider_updated_at<?)
        AND NOT EXISTS (SELECT 1 FROM orna_paddle_sandbox_events WHERE event_id=?)`).bind(subscriptionId,customerId,sub.plan,sub.status,sub.start,sub.end,sub.updated,sub.cancel,checkout.user_id,checkout.attempt_id,subscriptionId,customerId,sub.updated,event.event_id),
      db.prepare('INSERT INTO orna_paddle_sandbox_events(event_id,received_at) VALUES (?,?) ON CONFLICT DO NOTHING').bind(event.event_id,Date.now())
    ]);
    return json({ok:true});
  }catch{return error(503,'sandbox_reconciliation_unavailable');}
}
const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Orna · Paddle Sandbox</title><link rel="stylesheet" href="/assets/site.css"><link rel="stylesheet" href="${paddleSandboxBase}sandbox.css"><script defer src="https://cdn.paddle.com/paddle/v2/paddle.js"></script><script defer src="${paddleSandboxBase}sandbox.js"></script></head><body><main class="sandbox"><a href="/admin/orna/preview/">← Commercialization preview</a><header><img src="/assets/orna.png" alt="" width="40" height="40"><h1>Paddle Sandbox</h1></header><p class="notice">Test payments only. Production entitlements never change.</p><p id="configuration" role="status">Checking configuration…</p><p id="catalog" role="status">Checking Paddle catalog…</p><button id="check-catalog">Check Paddle connection</button><section class="plans"><article><h2>Orna Plus</h2><p><strong>$5</strong> / month</p><button data-plan="plus" disabled>Test Plus checkout</button></article><article><h2>Orna Pro</h2><p><strong>$10</strong> / month</p><button data-plan="pro" disabled>Test Pro checkout</button></article></section><section><h2>Sandbox subscription</h2><p id="state" aria-live="polite">—</p><button id="refresh">Refresh status</button> <button id="recover" hidden>Recover checkout</button><div id="management" hidden><p id="billing-period"></p><button id="portal">Manage billing</button> <button id="sync">Sync from Paddle</button> <button id="change-plan" hidden>Change plan</button><div id="quote" hidden><p id="quote-text"></p><button id="confirm-change">Confirm plan change</button> <button id="cancel-change">Cancel</button></div></div></section><div class="orna-sandbox-checkout-frame"></div><p id="message" role="status"></p></main></body></html>`;
const css=`.sandbox{max-width:800px;margin:48px auto;padding:0 20px 48px}.sandbox header{display:flex;align-items:center;gap:14px}.sandbox h1{font-size:30px}.sandbox .notice{padding:12px 16px;border:1px solid #9372d9;border-radius:8px}.sandbox .plans{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.sandbox article,.sandbox section:not(.plans){padding:20px;border:1px solid #8886;border-radius:12px;margin:12px 0}.sandbox button{background:#7653c5;color:white;padding:10px 16px;border:0;border-radius:8px;font:inherit;cursor:pointer}.sandbox button:disabled{opacity:.45;cursor:not-allowed}.sandbox strong{font-size:28px}.sandbox .orna-sandbox-checkout-frame{margin-top:20px}.sandbox #management{margin-top:16px}.sandbox #quote{margin-top:16px;padding:12px;border:1px solid #9372d9;border-radius:8px}.sandbox [hidden]{display:none!important}@media(max-width:600px){.sandbox .plans{grid-template-columns:1fr}}`;
const js=`(()=>{const root=${JSON.stringify(paddleSandboxBase)},by=id=>document.getElementById(id),buttons=[...document.querySelectorAll('[data-plan]')];let initialized=false;let catalog=null;let selectedQuote=null;let currentPlan=null;let managementBusy=false;let statusData=null;let statusBusy=false;let catalogBusy=false;let checkoutBusy=false;
async function get(path,opts){
  // Bound only read-only startup queries. Do not abort/retry a payment
  // mutation merely because its result has not arrived yet.
  const timeout=path==='status'?10000:path==='catalog'?20000:0;
  const controller=timeout?new AbortController():null;
  const timer=controller?setTimeout(()=>controller.abort(),timeout):null;
  try{
    const r=await fetch(root+path,{credentials:'same-origin',...opts,...(controller?{signal:controller.signal}:{})});
    if(r.redirected||r.status===401||r.status===403)throw Error('sign_in_required');
    if(!r.headers.get('content-type')?.includes('application/json'))throw Error('sandbox_invalid_response');
    const data=await r.json();if(!r.ok)throw Error(data.error||'Request failed');return data;
  }catch(e){if(controller?.signal.aborted)throw Error('sandbox_read_timeout');throw e;}
  finally{if(timer!==null)clearTimeout(timer);}
}
function renderCheckoutButtons(){
  const s=statusData?.checkout;
  for(const b of buttons)b.disabled=statusBusy||catalogBusy||checkoutBusy||!statusData?.ready||!catalog?.[b.dataset.plan]?.ok||!!(s&&(s.requested_plan!==b.dataset.plan||!s.transaction_id||s.status!=='awaiting_payment'));
}
async function refresh(){if(statusBusy)return;statusBusy=true;by('refresh').disabled=true;renderCheckoutButtons();try{const data=await get('status');statusData=data;by('configuration').textContent=data.ready?'Sandbox configured.': 'Missing or invalid configuration: '+Object.entries(data.configuration).filter(([,v])=>!v).map(([k])=>k).join(', ');const s=data.checkout;by('recover').hidden=s?.status!=='creating';currentPlan=s?.plan||null;by('management').hidden=!currentPlan;by('change-plan').hidden=s?.status!=='active'||!!s?.cancel_at_period_end;by('change-plan').textContent=s?.pending_plan?'Keep Pro':currentPlan==='plus'?'Upgrade to Pro':'Downgrade to Plus';by('billing-period').textContent=s?.period_end_at?(s.cancel_at_period_end?'Cancels on ':'Next renewal: ')+new Date(s.period_end_at).toLocaleDateString():'';if(s?.pending_plan&&!s.cancel_at_period_end)by('billing-period').textContent='Pro remains active. Renews as Plus on '+new Date(s.pending_effective_at).toLocaleDateString();by('state').textContent=s?s.status+' · '+s.effective_plan.toUpperCase()+' (sandbox only)':'No sandbox checkout yet';}catch(e){statusData=null;currentPlan=null;by('management').hidden=true;by('recover').hidden=true;by('quote').hidden=true;selectedQuote=null;by('state').textContent='Subscription status unavailable. Retry Refresh status.';by('configuration').textContent=messages[e.message]||'Could not load subscription status.';}finally{statusBusy=false;by('refresh').disabled=false;renderCheckoutButtons();}}
for(const b of buttons)b.addEventListener('click',async()=>{if(checkoutBusy||b.disabled)return;checkoutBusy=true;renderCheckoutButtons();try{const data=await get('checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({plan:b.dataset.plan})});if(!initialized){if(!window.Paddle)throw Error('Paddle.js unavailable');history.replaceState(null,'',root);Paddle.Environment.set('sandbox');Paddle.Initialize({token:data.client_token,eventCallback:e=>{if(e.name==='checkout.completed'){by('message').textContent='Test payment submitted. Refresh after the verified webhook arrives.';refresh();}}});initialized=true;}Paddle.Checkout.open({transactionId:data.transaction_id,settings:{displayMode:'inline',frameTarget:'orna-sandbox-checkout-frame',frameInitialHeight:450,frameStyle:'width:100%; min-width:312px; background-color:transparent; border:none;'}});by('message').textContent='Use Paddle sandbox test payment details only.';}catch(e){by('message').textContent=messages[e.message]||e.message;}finally{checkoutBusy=false;await refresh();renderCheckoutButtons();}});
const messages={sandbox_read_timeout:'Request timed out. Retry.',sign_in_required:'Sign in to SwordLab or renew Cloudflare Access, then retry.',sandbox_invalid_response:'Unexpected response. Refresh the page and sign in again if needed.',sandbox_api_key_rejected:'API key rejected. Verify the Sandbox key.',sandbox_price_permission_denied:'API key lacks price.read permission.',sandbox_transaction_permission_denied:'API key lacks transaction.write permission.',sandbox_price_not_found:'Price ID not found in this Sandbox account.',sandbox_price_mismatch:'Price must be active, USD, monthly, correct amount and no trial.',sandbox_default_payment_link_missing:'Set the Sandbox default payment link.',sandbox_provider_timeout:'Paddle API timed out. Retry the connection check.',sandbox_provider_network_error:'Could not reach Paddle API.',sandbox_provider_unexpected_redirect:'Paddle returned an unexpected redirect.',sandbox_provider_rate_limited:'Paddle rate limit. Retry later.',sandbox_provider_unavailable:'Paddle API temporarily unavailable.',sandbox_configuration:'Sandbox configuration incomplete.',sandbox_provider_request_rejected:'Paddle rejected the API request.',sandbox_provider_response:'Unexpected Paddle response.',sandbox_checkout_domain_not_approved:'Checkout URL domain is not approved; check the default payment link.',sandbox_transaction_creation_blocked:'Paddle blocked transaction creation; check account setup.',sandbox_transaction_quantity_invalid:'Price does not permit quantity 1.',sandbox_transaction_price_invalid:'Paddle rejected the transaction price or product.',sandbox_transaction_invalid_field:'Paddle rejected a transaction field.',sandbox_product_tax_category_not_approved:'Product tax category is not approved.',sandbox_payout_account_required:'Paddle requires payout account setup.',sandbox_recovery_too_early:'Please retry recovery after two minutes.',sandbox_recovery_unresolved:'Could not safely resolve the previous checkout. Do not create a duplicate.',sandbox_subscription_required:'A linked Sandbox subscription is required.',sandbox_change_not_available:'Plan changes are unavailable for this subscription right now.',sandbox_quote_changed:'The quote or subscription changed. Preview again before confirming.',sandbox_change_pending:'A previous change is unresolved. Sync from Paddle after two minutes before retrying.',sandbox_change_unresolved:'The change could not be confirmed. Sync from Paddle; do not retry blindly.',sandbox_portal_permission_denied:'API key lacks customer_portal_session.write permission.',sandbox_subscription_permission_denied:'API key lacks subscription.read or subscription.write permission.',sandbox_portal_response:'Unexpected Sandbox portal response.',sandbox_preview_response:'Paddle returned an invalid subscription preview.',sandbox_subscription_mismatch:'Paddle subscription identity or currency does not match the linked account.',sandbox_items_mismatch:'Paddle subscription items do not match the configured plan.',sandbox_subscription_state:'Unexpected Paddle subscription state.',sandbox_subscription_period:'Invalid Paddle subscription billing period.'};
async function checkCatalog(){if(catalogBusy)return;catalogBusy=true;catalog=null;by('check-catalog').disabled=true;by('catalog').textContent='Checking Paddle catalog…';renderCheckoutButtons();try{catalog=await get('catalog');by('catalog').textContent=['plus','pro'].map(p=>p.toUpperCase()+': '+(catalog[p].ok?'Verified':(messages[catalog[p].error]||catalog[p].error))).join(' · ');}catch(e){catalog=null;by('catalog').textContent=messages[e.message]||'Could not load Paddle catalog. Retry.';}finally{catalogBusy=false;by('check-catalog').disabled=false;renderCheckoutButtons();}}
by('recover').addEventListener('click',async()=>{by('recover').disabled=true;try{const result=await get('recover',{method:'POST'});by('message').textContent=result.result==='recovered'?'Existing Sandbox transaction recovered. Resume checkout.':'No matching transaction found. You may retry checkout.';}catch(e){by('message').textContent=messages[e.message]||e.message;}finally{by('recover').disabled=false;await refresh();}});
const post=(path,body)=>get(path,{method:'POST',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
const closeQuote=()=>{selectedQuote=null;by('quote').hidden=true;};
async function managementAction(fn){if(managementBusy)return;managementBusy=true;const controls=['portal','sync','change-plan','confirm-change','cancel-change'].map(by);for(const c of controls)c.disabled=true;try{await fn();}catch(e){by('message').textContent=messages[e.message]||e.message;}finally{managementBusy=false;for(const c of controls)c.disabled=false;await refresh();}}
by('portal').addEventListener('click',()=>managementAction(async()=>{const result=await post('portal');location.assign(result.url);}));
by('sync').addEventListener('click',()=>managementAction(async()=>{closeQuote();await post('sync');by('message').textContent='Sandbox subscription refreshed from Paddle.';}));
by('change-plan').addEventListener('click',()=>managementAction(async()=>{closeQuote();selectedQuote=await post('change-preview',{plan:currentPlan==='plus'?'pro':'plus'});const q=selectedQuote;by('quote-text').textContent=q.effective_at?'Keep Pro until '+new Date(q.effective_at).toLocaleDateString()+'. Renews as Plus at $5/month. No charge or credit today.':q.action==='none'?'Keep Pro. Cancel the scheduled downgrade. No charge or credit today.':q.from.toUpperCase()+' → '+q.to.toUpperCase()+' · Estimated prorated '+q.action+': '+new Intl.NumberFormat('en-US',{style:'currency',currency:q.currency}).format(q.amount_cents/100)+'. Change takes effect immediately; sandbox only.';by('quote').hidden=false;}));
by('cancel-change').addEventListener('click',closeQuote);
by('confirm-change').addEventListener('click',()=>managementAction(async()=>{if(!selectedQuote)return;const q=selectedQuote;closeQuote();const result=await post('change-plan',{quote:q,confirm:true});by('message').textContent=result.pending_plan?'Downgrade scheduled. Pro remains active until renewal.':'Sandbox plan changed to '+result.plan.toUpperCase()+'.';}));
by('check-catalog').addEventListener('click',checkCatalog);by('refresh').addEventListener('click',refresh);refresh();checkCatalog();})();`;
export async function sandboxPageRequest(request,env,userId,transport=fetch){
  const path=new URL(request.url).pathname;
  if(new URL(request.url).origin!==origin)return error(403,'invalid_origin');
  if([paddleSandboxBase,paddleSandboxBase+'sandbox.js',paddleSandboxBase+'sandbox.css'].includes(path)){
    if(!['GET','HEAD'].includes(request.method))return error(405,'method_not_allowed');
    const [body,type]=path.endsWith('.js')?[js,'application/javascript']:path.endsWith('.css')?[css,'text/css']:[html,'text/html'];
    return new Response(request.method==='HEAD'?null:body,{headers:{...headers,'Content-Type':type+'; charset=utf-8'}});
  }
  if(!userId)return error(401,'sign_in_required');
  if(path===paddleSandboxBase+'status'){
    if(request.method!=='GET')return error(405,'method_not_allowed');
    try{return json(await sandboxStatus(env,userId));}catch{return error(503,'sandbox_database_unavailable');}
  }
  if(path===paddleSandboxBase+'catalog'){
    if(request.method!=='GET')return error(405,'method_not_allowed');
    return json(await checkSandboxCatalog(env,transport));
  }
  if(['portal','sync','change-preview','change-plan'].some(op=>path===paddleSandboxBase+op)){
    if(request.method!=='POST')return error(405,'method_not_allowed');
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const op=path.slice(paddleSandboxBase.length);
    let input;
    if(op.startsWith('change-')){
      try{if(!request.headers.get('content-type')?.startsWith('application/json'))throw Error();input=JSON.parse(new TextDecoder().decode(await boundedBody(request,2048)));}catch{return error(400,'invalid_request');}
      if(!input||typeof input!=='object'||Array.isArray(input))return error(400,'invalid_request');
      if(op==='change-preview'&&(Object.keys(input).length!==1||!['plus','pro'].includes(input.plan)))return error(400,'invalid_plan');
      if(op==='change-plan'&&(Object.keys(input).length!==2||input.confirm!==true||!input.quote||typeof input.quote!=='object'))return error(400,'invalid_request');
    }
    try{
      if(op==='portal')return json(await createSandboxPortal(env,userId,transport));
      if(op==='sync')return json(await syncSandboxSubscription(env,userId,transport));
      if(op==='change-preview')return json(await previewSandboxPlanChange(env,userId,input.plan,transport));
      return json(await applySandboxPlanChange(env,userId,input.quote,transport));
    }catch(e){
      const code=diagnosticCode(e);
      return error(['sandbox_subscription_required','sandbox_change_not_available','sandbox_quote_changed','sandbox_change_pending','sandbox_change_unresolved'].includes(code)?409:503,code);
    }
  }
  if(path===paddleSandboxBase+'recover'){
    if(request.method!=='POST')return error(405,'method_not_allowed');
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    try{return json(await recoverSandboxCheckout(env,userId,transport));}
    catch(e){return error(['sandbox_recovery_too_early','sandbox_recovery_unresolved'].includes(e.message)?409:503,diagnosticCode(e));}
  }
  if(path===paddleSandboxBase+'checkout'){
    if(request.method!=='POST')return error(405,'method_not_allowed');
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    let input;try{if(!request.headers.get('content-type')?.startsWith('application/json'))throw Error();input=JSON.parse(new TextDecoder().decode(await boundedBody(request,1024)));}catch{return error(400,'invalid_request');}
    if(!input||Object.keys(input).length!==1||!['plus','pro'].includes(input.plan))return error(400,'invalid_plan');
    try{return json({...await createSandboxCheckout(env,userId,input.plan,transport),client_token:env.PADDLE_SANDBOX_CLIENT_TOKEN});}
    catch(e){return error(['existing_checkout','checkout_creation_unresolved'].includes(e.message)?409:503,diagnosticCode(e));}
  }
  return error(404,'not_found');
}
