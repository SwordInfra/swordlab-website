import {pdfUsageSql} from './storage-quota.mjs';
import {commercializationEnabled} from './billing.mjs';
import {liveConfiguration,liveCheckoutOptions} from './paddle-live.mjs';

const pricing='/products/orna/pricing',subscription='/console/orna/subscription',install='/products/orna/download';
const exact=(path,base)=>[base,base+'/',base+'/index.html'].includes(path);
const placeholderStart='<!-- billing-prelaunch:start -->',placeholderEnd='<!-- billing-prelaunch:end -->';
const module='<script type="module" src="/assets/orna-coming-soon.js"></script>';
const activeSubscription=`<section class="settings-card billing-subscription" data-live-billing aria-label="Subscription">
        <p id="billing-message" role="status" aria-live="polite">Loading subscription…</p>
        <button id="billing-retry" type="button" class="secondary" hidden>Retry</button>
        <div id="billing-details" hidden>
          <div class="billing-subscription-head"><div><p>Current plan</p><h2 id="billing-plan"></h2><p id="billing-price"></p><p id="billing-period"></p></div><a class="secondary" href="/products/orna/pricing/">View plans</a></div>
          <div id="billing-usage" hidden>
            <div class="billing-usage"><div><span>Cloud storage</span><span id="billing-storage-value"></span></div><progress id="billing-storage" aria-label="Cloud storage" max="1" value="0"></progress></div>
            <div class="billing-usage"><div><span>Synced records</span><span id="billing-records-value"></span></div><progress id="billing-records" aria-label="Synced records" max="1" value="0"></progress></div>
            <div class="billing-usage"><div><span>Connected devices</span><span id="billing-devices-value"></span></div><progress id="billing-devices" aria-label="Connected devices" max="1" value="0"></progress></div>
          </div>
          <p id="billing-usage-unavailable" hidden>Cloud usage is temporarily unavailable.</p>
          <div id="billing-purchase" class="billing-actions" hidden>
            <button id="billing-plus" type="button" class="primary">Get Plus</button>
            <button id="billing-pro" type="button" class="secondary">Get Pro</button>
            <button id="billing-trial" type="button" class="secondary" hidden>Start 7-day Pro trial</button>
          </div>
          <div id="billing-pending" hidden><p id="billing-pending-copy"></p><div class="billing-actions">
            <button id="billing-resume" type="button" class="primary" hidden>Resume checkout</button>
            <button id="billing-recover" type="button" class="secondary" hidden>Recover checkout</button>
            <button id="billing-abandon" type="button" class="secondary" hidden>Cancel unpaid checkout</button>
          </div></div>
          <div id="billing-manage" class="billing-actions" hidden>
            <button id="billing-change" type="button" class="primary" hidden>Change plan</button>
            <button id="billing-portal" type="button" class="secondary">Manage billing</button>
            <button id="billing-resume-subscription" type="button" class="primary" hidden>Resume subscription</button>
            <button id="billing-cancel" type="button" class="secondary" hidden>Cancel subscription</button>
            <button id="billing-sync" type="button" class="secondary">Refresh status</button>
          </div>
        </div>
      </section>
      <dialog id="billing-confirmation" class="billing-dialog" aria-labelledby="billing-confirm-title">
        <h2 id="billing-confirm-title"></h2><p id="billing-confirm-copy"></p>
        <div class="billing-actions"><button id="billing-confirm" type="button" class="primary">Confirm</button><button id="billing-back" type="button" class="secondary">Back</button></div>
      </dialog>`;
export function liveBillingPage(path,html){
  if(exact(path,pricing)){
    const buttons=['primary','secondary'].map(c=>`<button class="${c} billing-cta" disabled>Coming soon</button>`);
    if(buttons.some(b=>html.split(b).length!==2))return null;
    return html.replace(buttons[0],`<a class="primary billing-cta" href="${subscription}/?plan=plus">Get Plus</a>`)
      .replace(buttons[1],`<a class="secondary billing-cta" href="${subscription}/?plan=pro">Get Pro</a>`)
      .replace('Compare Orna Free, Plus and Pro plans. Paid subscriptions are coming soon.','Compare Orna Free, Plus and Pro plans.');
  }
  if(exact(path,install)){
    const offer='<div><h2 id="trial-title">7-day Pro trial is coming soon</h2><p>Experience Orna Pro for free when subscriptions launch. No credit card required.</p></div>';
    if(html.split(offer).length!==2)return null;
    return html.replace(offer,'<div><h2 id="trial-title">7-day Pro trial</h2><p>Try Orna Pro for seven days. No credit card or automatic subscription.</p><a href="/console/orna/subscription/">Start 7-day Pro trial</a></div>');
  }
  if(exact(path,subscription)){
    const start=html.indexOf(placeholderStart),end=html.indexOf(placeholderEnd);
    if(start<0||end<=start||html.split(module).length!==2)return null;
    return (html.slice(0,start)+activeSubscription+html.slice(end+placeholderEnd.length)).replace(module,'<script type="module" src="/assets/orna-live-billing.js"></script>');
  }
  return null;
}
// Retain's installation checker requires a normal public marketing page,
 // without query parameters, authentication or redirects. Do not initialize
 // Paddle.js on a transaction-bearing URL; keep the checkout gate separate.
async function retainVerificationAsset(request,env,url){
  if(request.method!=='GET'||url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||url.pathname!=='/products/orna/'||url.search)return null;
  let token;try{({token}=liveCheckoutOptions(env));}catch{return null;}
  const headers=new Headers(request.headers);
  headers.delete('if-none-match');headers.delete('if-modified-since');
  const clean=new URL(url);clean.search='';
  const response=await env.ASSETS.fetch(new Request(clean,{headers,method:'GET'}));
  if(response.status!==200||!response.headers.get('content-type')?.includes('text/html'))return response;
  const original=await response.text();
  const marker='</head>';
  if(original.split(marker).length!==2)return new Response('Verification unavailable',{status:503,headers:{'Cache-Control':'no-store'}});
  // Keep the SDK URL and initialization visible in the original HTML:
  // Paddle's installation checker may not execute dynamically loaded JS.
  // Defer the external script so marketing content is not parser-blocked.
  const snippet=`<script src="https://cdn.paddle.com/paddle/v2/paddle.js" defer referrerpolicy="no-referrer"></script>
<script id="orna-retain-verification" type="text/javascript">
document.addEventListener("DOMContentLoaded", () => {
  if (location.pathname !== "/products/orna/" || location.search || location.hash || typeof window.Paddle?.Initialize !== "function") return;
  try { Paddle.Initialize({ token: "${token}" }); } catch { /* Marketing content remains usable. */ }
}, { once: true });
</script>
`;
  const html=original.replace(marker,snippet+marker);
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
  if(request.method!=='GET'||url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||!commercializationEnabled(env)||!env.AUTH_DB||!(env.BETTER_AUTH_SECRET?.length>=32)||!liveConfiguration(env).ready||(!exact(url.pathname,pricing)&&!exact(url.pathname,subscription)&&!exact(url.pathname,install)))return null;
  // No conditional response or stale cached enabled markup. Static prelaunch
  // assets remain unchanged and are the only HTML returned while disabled.
  const headers=new Headers(request.headers);headers.delete('if-none-match');headers.delete('if-modified-since');
  const response=await env.ASSETS.fetch(new Request(request,{headers}));
  if(response.status!==200||!response.headers.get('content-type')?.includes('text/html'))return response;
  const original=await response.text(),html=liveBillingPage(url.pathname,original);
  const resultHeaders=new Headers(response.headers);
  for(const key of ['content-length','content-encoding','etag','last-modified'])resultHeaders.delete(key);
  resultHeaders.set('Cache-Control','no-store');
  return new Response(html??original,{status:200,headers:resultHeaders});
}
export async function getBillingUsage(db,userId,online=false,now=Date.now()){
  const row=await db.prepare(`SELECT ${pdfUsageSql('u.id')} AS storage_bytes,
    (SELECT COUNT(*) FROM orna_library l WHERE l.user_id=u.id AND json_extract(l.payload,'$.kind')='record') AS synced_records,
    (SELECT COUNT(*) FROM orna_device_session d WHERE d.user_id=u.id${online?' AND d.lease_expires_at>?':''}) AS devices
    FROM user u WHERE u.id=?`).bind(...(online?[now]:[]),userId).first();
  if(!row||!['storage_bytes','synced_records','devices'].every(k=>Number.isSafeInteger(row[k])&&row[k]>=0))throw Error('billing_usage_unavailable');
  return row;
}
