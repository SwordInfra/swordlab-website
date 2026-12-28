import {pdfUsageSql} from './storage-quota.mjs';
import {checkoutEnabled,resolveEntitlements} from './billing.mjs';
import {liveConfiguration,liveCheckoutOptions} from './paddle-live.mjs';

const pricing='/products/orna/pricing',subscription='/console/orna/subscription';
const exact=(path,base)=>[base,base+'/',base+'/index.html'].includes(path);
const hasPaymentQuery=url=>[...url.searchParams.keys()].some(key=>key.toLowerCase()==='_ptxn');
function publicRetainHtml(html,token){
  const marker='</head>';
  if(html.split(marker).length!==2||html.includes('https://cdn.paddle.com/paddle/v2/paddle.js'))return null;
  // Official public-facing configuration. The client token is publishable.
  const snippet=`<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script type="text/javascript">
  Paddle.Initialize({
    token: "${token}",
  });
</script>
`;
  return html.replace(marker,snippet+marker);
}
export function liveBillingPage(path,html,{checkout=false}={}){
  if(exact(path,pricing)){
    const buttons=['primary','secondary'].map(c=>`<button class="${c} billing-cta" disabled>Temporarily unavailable</button>`);
    if(buttons.some(b=>html.split(b).length!==2))return null;
    if(!checkout)return html;
    return html.replace(buttons[0],`<a class="primary billing-cta" href="${subscription}/?plan=plus">Get Plus</a>`)
      .replace(buttons[1],`<a class="secondary billing-cta" href="${subscription}/?plan=pro">Get Pro</a>`);
  }
  if(exact(path,subscription)){
    const marker='data-live-billing data-checkout-enabled="false"';
    if(html.split(marker).length!==2)return null;
    return checkout?html.replace(marker,'data-live-billing data-checkout-enabled="true"')
      .replace('<script src="/assets/orna-early.js"','<script src="/assets/orna-early.js" data-checkout'):html;
  }
  return null;
}
// Use the official public marketing snippet verbatim. Retain emails
// return customers to this page; do not remove the snippet for unknown query
// parameters. Only exclude the documented automatic Checkout transaction
// parameter (including encoded and case variants) from this public route.
async function retainVerificationAsset(request,env,url){
  if(request.method!=='GET'||url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||url.pathname!=='/products/orna/'||hasPaymentQuery(url))return null;
  let token;try{({token}=liveCheckoutOptions(env));}catch{return null;}
  const headers=new Headers(request.headers);
  headers.delete('if-none-match');headers.delete('if-modified-since');
  const clean=new URL(url);clean.search='';
  const response=await env.ASSETS.fetch(new Request(clean,{headers,method:'GET'}));
  if(response.status!==200||!response.headers.get('content-type')?.includes('text/html'))return response;
  const original=await response.text();
  const html=publicRetainHtml(original,token);
  if(!html)return new Response('Verification unavailable',{status:503,headers:{'Cache-Control':'no-store'}});
  const out=new Headers(response.headers);
  for(const name of ['content-length','content-encoding','etag','last-modified'])out.delete(name);
  out.set('Cache-Control','no-store');
  out.set('Referrer-Policy','no-referrer');
  return new Response(html,{status:200,headers:out});
}
export async function liveBillingAsset(request,env){
  const url=new URL(request.url);
  const verification=await retainVerificationAsset(request,env,url);
  if(verification)return verification;
  if(request.method!=='GET'||url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||!env.AUTH_DB||!(env.BETTER_AUTH_SECRET?.length>=32)||(!exact(url.pathname,pricing)&&!exact(url.pathname,subscription)))return null;
  // Never serve stale purchase availability. Static pages default to checkout off.
  const headers=new Headers(request.headers);headers.delete('if-none-match');headers.delete('if-modified-since');
  const response=await env.ASSETS.fetch(new Request(request,{headers}));
  if(response.status!==200||!response.headers.get('content-type')?.includes('text/html'))return response;
  const original=await response.text();
  let html=liveBillingPage(url.pathname,original,{checkout:checkoutEnabled(env)&&liveConfiguration(env).ready});
  let publicRetain=false;
  // Pricing is also a public-facing Paddle page per the integration guide.
  // Keep the existing purchase gate, and never load Paddle.js on a public
  // transaction-bearing URL (the verified Subscription route owns Checkout).
  if(html&&exact(url.pathname,pricing)&&!hasPaymentQuery(url)){
    let token;try{({token}=liveCheckoutOptions(env));}catch{/* provider config unavailable */}
    if(token){
      const initialized=publicRetainHtml(html,token);
      if(initialized){html=initialized;publicRetain=true;}
    }
  }
  const resultHeaders=new Headers(response.headers);
  for(const key of ['content-length','content-encoding','etag','last-modified'])resultHeaders.delete(key);
  resultHeaders.set('Cache-Control','no-store');
  if(publicRetain)resultHeaders.set('Referrer-Policy','no-referrer');
  return new Response(html??original,{status:200,headers:resultHeaders});
}
export async function getBillingUsage(db,userId,now=Date.now()){
  const row=await db.prepare(`SELECT ${pdfUsageSql('u.id')} AS storage_bytes,
    (SELECT COUNT(*) FROM orna_library l WHERE l.user_id=u.id AND json_extract(l.payload,'$.kind')='record') AS synced_records,
    (SELECT COUNT(*) FROM orna_device_session d WHERE d.user_id=u.id AND d.lease_expires_at>?) AS devices
    FROM user u WHERE u.id=?`).bind(now,userId).first();
  if(!row||!['storage_bytes','synced_records','devices'].every(k=>Number.isSafeInteger(row[k])&&row[k]>=0))throw Error('billing_usage_unavailable');
  return row;
}

export const usageStatement=(db,userId)=>db.prepare(`SELECT ${pdfUsageSql('u.id')} AS storage_bytes,
      (SELECT COUNT(*) FROM orna_library l WHERE l.user_id=u.id AND json_extract(l.payload,'$.kind')='record') AS synced_records
      FROM user u WHERE u.id=?`).bind(userId);

// Use a single D1 batch snapshot for the cloud-only metrics and grant rows.
// No device count is needed here. The validated entitlement view retains
// every grant's time bounds, including grants that do not win plan precedence.
export async function getCloudUsage(db,userId,now=Date.now()){
  const [usage,subscription,trial,grant]=(await db.batch([
    usageStatement(db,userId),
    ...['orna_subscriptions','orna_trials','orna_admin_grants'].map(table=>
      db.prepare('SELECT * FROM '+table+' WHERE user_id=?').bind(userId))
  ])).map(result=>result.results[0]??null);
  return cloudUsageView(usage,resolveEntitlements(subscription,trial,now,grant),now);
}
export function cloudUsageView(usage,view,now){
  if(!usage||!['storage_bytes','synced_records'].every(key=>Number.isSafeInteger(usage[key])&&usage[key]>=0))throw Error('billing_usage_unavailable');
  // Match cloudAccess's historical-grant semantics, not merely the winning
  // plan. Future-only grants do not constitute a retained entitlement.
  const hadGrant=[view.subscription?.period_start_at,view.trial.started_at,view.admin_grant?.started_at].some(start=>start!=null&&start<=now);
  return {storage_bytes:usage.storage_bytes,synced_records:usage.synced_records,
    effective_plan:view.effective_plan,limits:view.entitlements.limits,capabilities:view.entitlements.capabilities,
    retention:{state:view.entitlements.capabilities.cloud_sync?'eligible':(usage.storage_bytes>0||usage.synced_records>0||hadGrant)?'retained':'unentitled'}};
}
