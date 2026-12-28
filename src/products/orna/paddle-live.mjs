// Production-only primitives. No payment mutations or public routes in this phase.
import {plans} from './billing.mjs';
import {verifyPaddleSignature} from './paddle-signature.mjs';
const api='https://api.paddle.com';
const id=(value,prefix)=>typeof value==='string'&&new RegExp('^'+prefix+'_[A-Za-z0-9_]{1,96}$').test(value);
const validKey=env=>typeof env.PADDLE_LIVE_API_KEY==='string'&&/^pdl_live_apikey_[A-Za-z0-9_-]+$/.test(env.PADDLE_LIVE_API_KEY);
const validToken=env=>typeof env.PADDLE_LIVE_CLIENT_TOKEN==='string'&&/^live_[A-Za-z0-9_-]+$/.test(env.PADDLE_LIVE_CLIENT_TOKEN);
const validSecret=env=>typeof env.PADDLE_LIVE_WEBHOOK_SECRET==='string'&&env.PADDLE_LIVE_WEBHOOK_SECRET.length>=16&&env.PADDLE_LIVE_WEBHOOK_SECRET!==env.PADDLE_SANDBOX_WEBHOOK_SECRET;
const prices=env=>({plus:env.PADDLE_LIVE_PLUS_PRICE_ID,pro:env.PADDLE_LIVE_PRO_PRICE_ID});
const validPrices=env=>{const p=prices(env),sandbox=[env.PADDLE_SANDBOX_PLUS_PRICE_ID,env.PADDLE_SANDBOX_PRO_PRICE_ID];return id(p.plus,'pri')&&id(p.pro,'pri')&&p.plus!==p.pro&&!sandbox.includes(p.plus)&&!sandbox.includes(p.pro);};
export function liveConfiguration(env){
  const configuration={api_key:validKey(env),client_token:validToken(env),prices:validPrices(env),webhook_secret:validSecret(env)};
  return {environment:'production',ready:Object.values(configuration).every(Boolean),configuration};
}
// Only the server-owned plan IDs may enter the provider request. No credentials
// are sent to a redirected host, and no provider response body is logged.
export async function readLivePrice(env,plan,transport=fetch){
  if(!['plus','pro'].includes(plan))throw Error('invalid_plan');
  if(!validKey(env)||!validPrices(env))throw Error('live_configuration');
  const priceId=prices(env)[plan];
  let r;try{r=await transport(api+'/prices/'+priceId,{method:'GET',redirect:'manual',headers:{Authorization:'Bearer '+env.PADDLE_LIVE_API_KEY,'Paddle-Version':'1'},signal:AbortSignal.timeout(10000)});}catch{throw Error('live_provider_unavailable');}
  if(r.status===403)throw Error('live_provider_forbidden');
  if(!r.ok)throw Error('live_provider_unavailable');
  let p;try{p=(await r.json()).data;}catch{throw Error('live_provider_response');}
  if(!p||p.id!==priceId||p.status!=='active'||p.unit_price?.currency_code!=='USD'||p.unit_price?.amount!==String(plans[plan].monthly_price_usd_cents)||p.billing_cycle?.interval!=='month'||p.billing_cycle?.frequency!==1||p.trial_period!==null||!Number.isSafeInteger(p.quantity?.minimum)||!Number.isSafeInteger(p.quantity?.maximum)||p.quantity.minimum!==1||p.quantity.maximum<1)throw Error('live_price_mismatch');
  return priceId;
}
export async function checkLiveCatalog(env,transport=fetch){
  return Object.fromEntries(await Promise.all(['plus','pro'].map(async plan=>{try{await readLivePrice(env,plan,transport);return [plan,{ok:true}];}catch(e){return [plan,{ok:false,error:e.message}];}})));
}
// Caller must obtain the customer ID from the authenticated production identity
// mapping, never from a request parameter, email or internal SwordLab ID.
export function liveCheckoutOptions(env,boundCustomerId){
  if(!validToken(env))throw Error('live_configuration');
  if(boundCustomerId!=null&&!id(boundCustomerId,'ctm'))throw Error('live_customer_identity');
  return {token:env.PADDLE_LIVE_CLIENT_TOKEN,...(boundCustomerId==null?{}:{pwCustomer:{id:boundCustomerId}})};
}
// Retain is read-only and independent of purchase availability. Only a
// server-bound Live customer may identify a signed-in user to Paddle.js.
export async function liveRetainInitialization(env,userId){
  const linked=await env.AUTH_DB.prepare('SELECT provider,customer_id FROM orna_payment_identities WHERE user_id=?').bind(userId).first();
  return retainView(env,linked);
}
export function retainView(env,linked){
  if(linked?.provider!=='paddle_live')return {initialize:null};
  if(!id(linked.customer_id,'ctm'))throw Error('live_customer_identity');
  return {initialize:liveCheckoutOptions(env,linked.customer_id)};
}
const ipv4=value=>typeof value==='string'&&/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)&&value.split('.').every(part=>Number(part)<=255);
// Short isolate-local TTL; never use an expired allowlist if refresh fails.
// Only /32 entries are accepted. Do not share in-flight I/O promises across
// Worker request contexts; share completed cache values only.
export function createLiveIpVerifier({transport=fetch,now=Date.now,ttlMs=300000}={}){
  let cache=null,expires=0;
  async function load(){
    try{
      const r=await transport(api+'/ips',{method:'GET',redirect:'manual',signal:AbortSignal.timeout(2500)});
      if(!r.ok)throw Error();
      const rows=(await r.json()).data?.ipv4_cidrs;
      if(!Array.isArray(rows)||!rows.length||rows.length>1024||rows.some(x=>typeof x!=='string'||!x.endsWith('/32')||!ipv4(x.slice(0,-3))))throw Error();
      cache=new Set(rows.map(x=>x.slice(0,-3)));expires=now()+ttlMs;return cache;
    }catch{cache=null;expires=0;throw Error('live_ip_allowlist_unavailable');}
  }
  return async ip=>{
    if(!ipv4(ip))return false;
    if(cache&&now()<expires)return cache.has(ip);
    return (await load()).has(ip);
  };
}
const allowedIp=createLiveIpVerifier();
async function boundedBody(request){
  const reader=request.body?.getReader();if(!reader)throw Error('live_webhook_body');
  const chunks=[];let length=0;
  while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>1048576){await reader.cancel();throw Error('live_webhook_body');}chunks.push(value);}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
}
// Only call from the Cloudflare ingress route where CF-Connecting-IP is supplied
// by the edge. The original signature is checked over raw, bounded bytes.
// Authenticated JSON is not entitlement proof; callers must fetch current state.
export async function verifyLiveWebhook(request,env,verifyIp=allowedIp){
  if(request.method!=='POST')throw Error('live_webhook_method');
  if(!validSecret(env))throw Error('live_configuration');
  const ip=request.headers.get('CF-Connecting-IP');
  if(!ipv4(ip)||!await verifyIp(ip))throw Error('live_webhook_source');
  const raw=await boundedBody(request);
  if(!await verifyPaddleSignature(raw,request.headers.get('Paddle-Signature'),env.PADDLE_LIVE_WEBHOOK_SECRET))throw Error('live_webhook_signature');
  let event;try{event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{throw Error('live_webhook_body');}
  if(!event||typeof event!=='object'||Array.isArray(event))throw Error('live_webhook_body');
  return event;
}
