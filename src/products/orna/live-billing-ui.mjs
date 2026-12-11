import {pdfUsageSql} from './storage-quota.mjs';
import {commercializationEnabled,checkoutEnabled,getEntitlements} from './billing.mjs';
import {cloudAccess} from './cloud-retention.mjs';
import {liveConfiguration,liveCheckoutOptions} from './paddle-live.mjs';

const pricing='/products/orna/pricing',subscription='/console/orna/subscription',install='/products/orna/download';
const exact=(path,base)=>[base,base+'/',base+'/index.html'].includes(path);
const placeholderStart='<!-- billing-prelaunch:start -->',placeholderEnd='<!-- billing-prelaunch:end -->';
const module='<script type="module" src="/assets/orna-coming-soon.js"></script>';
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
const activeSubscription=`<section class="billing-subscription" data-live-billing aria-label="Subscription">
        <p id="billing-message" role="status" aria-live="polite">Loading subscription…</p>
        <button id="billing-retry" type="button" class="secondary" hidden>Retry</button>
        <div id="billing-details" hidden>
          <section class="settings-card"><div class="billing-subscription-head"><div><p>Current plan</p><div class="billing-plan-title"><h2 id="billing-plan"></h2><span class="entitlement-label" id="billing-trial-badge" hidden>Trial active</span></div><p id="billing-price"></p><p id="billing-period"></p></div><a class="secondary" href="/products/orna/pricing/">View plans</a></div>
          <p id="billing-trial-note" class="settings-hint" hidden>Your trial ends automatically without charge.</p>
          <div id="billing-purchase" class="billing-actions" hidden>
            <button id="billing-plus" type="button" class="primary">Get Plus</button>
            <button id="billing-pro" type="button" class="secondary">Get Pro</button>
          </div>
          </section>
          <section id="billing-pending" class="settings-card" hidden><div class="cloud-usage-head"><h2>Pending order</h2><span id="billing-pending-status" class="pending-order-status">Awaiting payment</span></div><p id="billing-pending-copy"></p><div class="billing-actions">
            <button id="billing-resume" type="button" class="primary" hidden>Resume checkout</button>
            <button id="billing-recover" type="button" class="secondary" hidden>Recover checkout</button>
            <button id="billing-abandon" type="button" class="secondary" hidden>Cancel unpaid checkout</button>
          </div></section>
          <section id="billing-manage" class="settings-card" hidden><h2>Billing and payment</h2><div class="billing-actions">
            <button id="billing-change" type="button" class="primary" hidden>Change plan</button>
            <button id="billing-portal" type="button" class="secondary">Manage billing</button>
            <button id="billing-resume-subscription" type="button" class="primary" hidden>Resume subscription</button>
            <button id="billing-cancel" type="button" class="secondary" hidden>Cancel subscription</button>
            <button id="billing-sync" type="button" class="secondary">Refresh status</button>
          </div></section>
        </div>
      </section>
      <dialog id="billing-confirmation" class="billing-dialog" aria-labelledby="billing-confirm-title">
        <h2 id="billing-confirm-title"></h2><p id="billing-confirm-copy"></p>
        <div class="billing-actions"><button id="billing-confirm" type="button" class="primary">Confirm</button><button id="billing-back" type="button" class="secondary">Back</button></div>
      </dialog>`;
export function liveBillingPage(path,html,{checkout=false}={}){
  if(exact(path,pricing)){
    const buttons=['primary','secondary'].map(c=>`<button class="${c} billing-cta" disabled>Coming soon</button>`);
    if(buttons.some(b=>html.split(b).length!==2))return null;
    if(!checkout)return html;
    return html.replace(buttons[0],`<a class="primary billing-cta" href="${subscription}/?plan=plus">Get Plus</a>`)
      .replace(buttons[1],`<a class="secondary billing-cta" href="${subscription}/?plan=pro">Get Pro</a>`)
      .replace('Compare Orna Free, Plus and Pro plans. Paid subscriptions are coming soon.','Compare Orna Free, Plus and Pro plans.');
  }
  if(exact(path,install)){
    const offer='<div><h2 id="trial-title">7-day Pro trial is coming soon</h2><p>Experience Orna Pro for free when subscriptions launch. No credit card required.</p></div>';
    if(html.split(offer).length!==2)return null;
    return html.replace(offer,'<div><h2 id="trial-title">7-day Pro trial</h2><p>New accounts automatically receive seven days of Pro after email verification. No credit card or automatic subscription.</p></div>');
  }
  if(exact(path,subscription)){
    const start=html.indexOf(placeholderStart),end=html.indexOf(placeholderEnd);
    if(start<0||end<=start||html.split(module).length!==2)return null;
    return (html.slice(0,start)+activeSubscription.replace('data-live-billing','data-live-billing data-checkout-enabled='+JSON.stringify(String(checkout)))+html.slice(end+placeholderEnd.length)).replace(module,'<script type="module" src="/assets/orna-live-billing.js"></script>');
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
  if(request.method!=='GET'||url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||!commercializationEnabled(env)||!env.AUTH_DB||!(env.BETTER_AUTH_SECRET?.length>=32)||(!exact(url.pathname,pricing)&&!exact(url.pathname,subscription)&&!exact(url.pathname,install)))return null;
  // No conditional response or stale cached enabled markup. Static prelaunch
  // assets remain unchanged and are the only HTML returned while disabled.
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

// The cloud page owns cloud metrics; the existing combined usage contract is unchanged.
export async function getCloudUsage(db,userId,now=Date.now()){
  const [usage,view,access]=await Promise.all([getBillingUsage(db,userId,now),getEntitlements(db,userId,now),cloudAccess(db,userId,now)]);
  return {storage_bytes:usage.storage_bytes,synced_records:usage.synced_records,
    effective_plan:view.effective_plan,limits:view.entitlements.limits,capabilities:view.entitlements.capabilities,
    retention:{state:access.allowed?'eligible':(usage.storage_bytes>0||usage.synced_records>0||access.state==='retained')?'retained':'unentitled'}};
}
