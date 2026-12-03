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
    response=await transport(api+path,{method,redirect:'manual',headers:{Authorization:'Bearer '+env.PADDLE_SANDBOX_API_KEY,'Content-Type':'application/json','Paddle-Version':'1'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
  }catch(e){throw Error(['TimeoutError','AbortError'].includes(e?.name)?'sandbox_provider_timeout':'sandbox_provider_network_error');}
  // Cloudflare Workers before 2026-12-22 reject redirect:error before sending
  // a request. Manual mode is portable and must never forward the bearer key.
  if([301,302,303,307,308].includes(response.status))throw Error('sandbox_provider_unexpected_redirect');
  if(!response.ok){
    let code;try{code=(await response.json()).error?.code;}catch{}
    if(code==='invalid_token'||code==='authentication_missing'||code==='authentication_malformed'||response.status===401)throw Error('sandbox_api_key_rejected');
    if(response.status===403)throw Error(priceRequest?'sandbox_price_permission_denied':'sandbox_transaction_permission_denied');
    if(response.status===404&&priceRequest)throw Error('sandbox_price_not_found');
    if(response.status===429)throw Error('sandbox_provider_rate_limited');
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
      failure.definitiveRejection=method==='POST'&&path==='/transactions'&&response.status===400;
      throw failure;
    }
    if(response.status>=500)throw Error('sandbox_provider_unavailable');
    throw Error('sandbox_provider_request_rejected');
  }
  let result;try{result=await response.json();}catch{throw Error('sandbox_provider_response');}
  if(!result?.data||typeof result.data!=='object')throw Error('sandbox_provider_response');
  return includeMeta?result:result.data;
}
const diagnosticErrors=new Set(['sandbox_configuration','sandbox_api_key_rejected','sandbox_price_permission_denied','sandbox_transaction_permission_denied','sandbox_price_not_found','sandbox_provider_rate_limited','sandbox_default_payment_link_missing','sandbox_provider_unavailable','sandbox_provider_timeout','sandbox_provider_network_error','sandbox_provider_unexpected_redirect','sandbox_provider_response','sandbox_provider_request_rejected','sandbox_price_mismatch','existing_checkout','checkout_creation_unresolved','sandbox_checkout_domain_not_approved','sandbox_transaction_creation_blocked','sandbox_transaction_quantity_invalid','sandbox_transaction_price_invalid','sandbox_transaction_invalid_field','sandbox_product_tax_category_not_approved','sandbox_payout_account_required','sandbox_recovery_too_early','sandbox_recovery_unresolved']);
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
function view(row){
  if(!row)return null;
  return {requested_plan:row.requested_plan,transaction_id:row.transaction_id,status:row.status,plan:row.plan,period_end_at:row.period_end_at,cancel_at_period_end:!!row.cancel_at_period_end,
    effective_plan:row.status==='active'&&row.period_start_at<=Date.now()&&Date.now()<row.period_end_at?row.plan:'free'};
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
const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Orna · Paddle Sandbox</title><link rel="stylesheet" href="/assets/site.css"><link rel="stylesheet" href="${paddleSandboxBase}sandbox.css"><script defer src="https://cdn.paddle.com/paddle/v2/paddle.js"></script><script defer src="${paddleSandboxBase}sandbox.js"></script></head><body><main class="sandbox"><a href="/admin/orna/preview/">← Commercialization preview</a><header><img src="/assets/orna.png" alt="" width="40" height="40"><h1>Paddle Sandbox</h1></header><p class="notice">Test payments only. Production entitlements never change.</p><p id="configuration" role="status">Checking configuration…</p><p id="catalog" role="status">Checking Paddle catalog…</p><button id="check-catalog">Check Paddle connection</button><section class="plans"><article><h2>Orna Plus</h2><p><strong>$5</strong> / month</p><button data-plan="plus" disabled>Test Plus checkout</button></article><article><h2>Orna Pro</h2><p><strong>$10</strong> / month</p><button data-plan="pro" disabled>Test Pro checkout</button></article></section><section><h2>Sandbox subscription</h2><p id="state" aria-live="polite">—</p><button id="refresh">Refresh status</button> <button id="recover" hidden>Recover checkout</button></section><div class="orna-sandbox-checkout-frame"></div><p id="message" role="status"></p></main></body></html>`;
const css=`.sandbox{max-width:800px;margin:48px auto;padding:0 20px 48px}.sandbox header{display:flex;align-items:center;gap:14px}.sandbox h1{font-size:30px}.sandbox .notice{padding:12px 16px;border:1px solid #9372d9;border-radius:8px}.sandbox .plans{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.sandbox article,.sandbox section:not(.plans){padding:20px;border:1px solid #8886;border-radius:12px;margin:12px 0}.sandbox button{background:#7653c5;color:white;padding:10px 16px;border:0;border-radius:8px;font:inherit;cursor:pointer}.sandbox button:disabled{opacity:.45;cursor:not-allowed}.sandbox strong{font-size:28px}.sandbox .orna-sandbox-checkout-frame{margin-top:20px}@media(max-width:600px){.sandbox .plans{grid-template-columns:1fr}}`;
const js=`(()=>{const root=${JSON.stringify(paddleSandboxBase)},by=id=>document.getElementById(id),buttons=[...document.querySelectorAll('[data-plan]')];let initialized=false;let catalog=null;
async function get(path,opts){const r=await fetch(root+path,{credentials:'same-origin',...opts});const data=await r.json();if(!r.ok)throw Error(data.error||'Request failed');return data;}
async function refresh(){try{const data=await get('status');by('configuration').textContent=data.ready?'Sandbox configured.': 'Missing or invalid configuration: '+Object.entries(data.configuration).filter(([,v])=>!v).map(([k])=>k).join(', ');const s=data.checkout;by('recover').hidden=s?.status!=='creating';by('state').textContent=s?s.status+' · '+s.effective_plan.toUpperCase()+' (sandbox only)':'No sandbox checkout yet';for(const b of buttons)b.disabled=!data.ready||!catalog?.[b.dataset.plan]?.ok||!!(s&&(s.requested_plan!==b.dataset.plan||!s.transaction_id||!['awaiting_payment'].includes(s.status)));}catch(e){by('configuration').textContent=e.message==='sign_in_required'?'Sign in to SwordLab, then return here.':e.message;}}
for(const b of buttons)b.addEventListener('click',async()=>{for(const x of buttons)x.disabled=true;try{const data=await get('checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({plan:b.dataset.plan})});if(!initialized){if(!window.Paddle)throw Error('Paddle.js unavailable');history.replaceState(null,'',root);Paddle.Environment.set('sandbox');Paddle.Initialize({token:data.client_token,eventCallback:e=>{if(e.name==='checkout.completed'){by('message').textContent='Test payment submitted. Refresh after the verified webhook arrives.';refresh();}}});initialized=true;}Paddle.Checkout.open({transactionId:data.transaction_id,settings:{displayMode:'inline',frameTarget:'orna-sandbox-checkout-frame',frameInitialHeight:450,frameStyle:'width:100%; min-width:312px; background-color:transparent; border:none;'}});by('message').textContent='Use Paddle sandbox test payment details only.';}catch(e){by('message').textContent=messages[e.message]||e.message;}finally{refresh();}});
const messages={sandbox_api_key_rejected:'API key rejected. Verify the Sandbox key.',sandbox_price_permission_denied:'API key lacks price.read permission.',sandbox_transaction_permission_denied:'API key lacks transaction.write permission.',sandbox_price_not_found:'Price ID not found in this Sandbox account.',sandbox_price_mismatch:'Price must be active, USD, monthly, correct amount and no trial.',sandbox_default_payment_link_missing:'Set the Sandbox default payment link.',sandbox_provider_timeout:'Paddle API timed out. Retry the connection check.',sandbox_provider_network_error:'Could not reach Paddle API.',sandbox_provider_unexpected_redirect:'Paddle returned an unexpected redirect.',sandbox_provider_rate_limited:'Paddle rate limit. Retry later.',sandbox_provider_unavailable:'Paddle API temporarily unavailable.',sandbox_configuration:'Sandbox configuration incomplete.',sandbox_provider_request_rejected:'Paddle rejected the API request.',sandbox_provider_response:'Unexpected Paddle response.',sandbox_checkout_domain_not_approved:'Checkout URL domain is not approved; check the default payment link.',sandbox_transaction_creation_blocked:'Paddle blocked transaction creation; check account setup.',sandbox_transaction_quantity_invalid:'Price does not permit quantity 1.',sandbox_transaction_price_invalid:'Paddle rejected the transaction price or product.',sandbox_transaction_invalid_field:'Paddle rejected a transaction field.',sandbox_product_tax_category_not_approved:'Product tax category is not approved.',sandbox_payout_account_required:'Paddle requires payout account setup.',sandbox_recovery_too_early:'Please retry recovery after two minutes.',sandbox_recovery_unresolved:'Could not safely resolve the previous checkout. Do not create a duplicate.'};
async function checkCatalog(){by('check-catalog').disabled=true;for(const b of buttons)b.disabled=true;try{catalog=await get('catalog');by('catalog').textContent=['plus','pro'].map(p=>p.toUpperCase()+': '+(catalog[p].ok?'Verified':(messages[catalog[p].error]||catalog[p].error))).join(' · ');}catch(e){catalog=null;by('catalog').textContent=e.message;}finally{by('check-catalog').disabled=false;await refresh();}}
by('recover').addEventListener('click',async()=>{by('recover').disabled=true;try{const result=await get('recover',{method:'POST'});by('message').textContent=result.result==='recovered'?'Existing Sandbox transaction recovered. Resume checkout.':'No matching transaction found. You may retry checkout.';}catch(e){by('message').textContent=messages[e.message]||e.message;}finally{by('recover').disabled=false;await refresh();}});
by('check-catalog').addEventListener('click',checkCatalog);by('refresh').addEventListener('click',refresh);checkCatalog();})();`;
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
