import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../src/index.mjs';
import {liveBillingPage} from '../src/products/orna/live-billing-ui.mjs';
const config={BETTER_AUTH_SECRET:'billing-test-secret-at-least-32-bytes',ORNA_COMMERCIALIZATION_ENABLED:'true',ORNA_CHECKOUT_ENABLED:'true',PADDLE_LIVE_API_KEY:'pdl_live_apikey_fixture',PADDLE_LIVE_CLIENT_TOKEN:'live_fixture',PADDLE_LIVE_PLUS_PRICE_ID:'pri_live_plus',PADDLE_LIVE_PRO_PRICE_ID:'pri_live_pro',PADDLE_LIVE_WEBHOOK_SECRET:'fixture-live-signing-secret'};
const origin='https://swordlab.dev';
const pricing='/products/orna/pricing/',subscription='/console/orna/subscription/',install='/products/orna/download/';
const assets={fetch:async request=>{const path=new URL(request.url).pathname;return new Response(await readFile(new URL('../public'+path+'index.html',import.meta.url),'utf8'),{headers:{'content-type':'text/html; charset=utf-8',etag:'old','cache-control':'public, max-age=3600'}});}};
test('live UI is selected by server gate; purchase additionally requires checkout gate and provider configuration',async()=>{
 for(const path of [pricing,subscription,install]){
  for(const env of [{},{...config,ORNA_COMMERCIALIZATION_ENABLED:'false'},{...config,PADDLE_LIVE_WEBHOOK_SECRET:undefined}]){
   const res=await worker.fetch(new Request(origin+path+'?live=true&plan=pro'),{...env,ASSETS:assets},{});
   assert.equal(res.status,200);const html=await res.text();assert.match(html,/Coming soon|coming soon/);assert.doesNotMatch(html,/orna-live-billing\.js|data-live-billing|Get Plus|Get Pro/);
  }
  const res=await worker.fetch(new Request(origin+path),{...config,ASSETS:assets,AUTH_DB:{}},{});
  assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(res.headers.get('etag'),null);
  const html=await res.text();assert.doesNotMatch(html,/Coming soon|trial is coming soon|pdl_live_apikey_fixture|fixture-live-signing-secret|orna-coming-soon\.js/);
  if(path!==pricing)assert.doesNotMatch(html,/live_fixture/);
  assert.match(html,path===pricing?/subscription\/\?plan=plus/:path===install?/Eligible accounts receive seven days of Orna Pro automatically/:/orna-live-billing\.js/);
 }
});
test('live page transformation fails closed if expected prelaunch anchors are absent',()=>{
 assert.equal(liveBillingPage(pricing,'<!doctype html><p>Unknown page</p>'),null);
 assert.equal(liveBillingPage(subscription,'<!doctype html><p>Unknown page</p>'),null);
});

test('Retain initializes on the public Orna marketing page without login, preserves the snippet for ordinary and provider-defined query keys, and never initializes on pricing or checkout',async()=>{
 const env={...config,ORNA_COMMERCIALIZATION_ENABLED:'false',AUTH_DB:{prepare(){assert.fail('public marketing page must not access account DB');}},ASSETS:assets};
 const marketing='/products/orna/';
 const check=(path,override={},options={})=>worker.fetch(new Request(origin+path,options),{...env,...override},{});
 const res=await check(marketing,{}, {headers:{'If-None-Match':'old'}});
 assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(res.headers.get('referrer-policy'),'no-referrer');assert.equal(res.headers.get('etag'),null);
 const html=await res.text();
 assert.match(html,/<script src="https:\/\/cdn\.paddle\.com\/paddle\/v2\/paddle\.js"><\/script>\s*<script type="text\/javascript">/);
 assert.match(html,/Paddle\.Initialize\(\{\s*token:\s*"live_fixture",\s*\}\);/);
 assert.doesNotMatch(html,/DOMContentLoaded|paddle\.js" defer/);
 assert.ok(html.indexOf("Paddle.Initialize(")<html.indexOf("</head>"));
 for(const search of ['?utm_source=chatgpt.com','?utm_medium=email&utm_campaign=launch','?cache_bust=1','?retain_check=anything','?anything=1','?utm_fake=1']){
  const tracked=await check(marketing+search);
  assert.equal(tracked.status,200);
  assert.equal(tracked.headers.get('cache-control'),'no-store');
  assert.match(await tracked.text(),/Paddle\.Initialize\(/);
 }
 assert.doesNotMatch(html,/Checkout\.open|data-client-token|src="\/assets\/orna-retain-verification\.js"/);
 assert.doesNotMatch(html,/pdl_live_apikey_fixture|fixture-live-signing-secret|pri_live_|ctm_|orna-live-billing\.js|checkout\/link/);
 for(const path of [pricing,subscription,install,marketing+'?_ptxn=txn_foreign',marketing+'?utm_source=chatgpt.com&_ptxn=txn_foreign',marketing+'?%5Fptxn=txn_foreign',marketing+'?_PTXN=txn_foreign',marketing+'?_ptxn=']){
  const normal=await check(path);assert.equal(normal.status,200,path);assert.doesNotMatch(await normal.text(),/Paddle\.Initialize|live_fixture/,path);
 }
 for(const override of [{PADDLE_LIVE_CLIENT_TOKEN:'test_fixture'},{PADDLE_LIVE_CLIENT_TOKEN:undefined},{PADDLE_LIVE_CLIENT_TOKEN:'live_fixture" onload="x'}]){
  assert.doesNotMatch(await (await check(marketing,override)).text(),/Paddle\.Initialize|live_fixture/);
 }
 assert.doesNotMatch(await (await worker.fetch(new Request('https://other.example'+marketing),env,{})).text(),/Paddle\.Initialize|live_fixture/);
 assert.match(await (await check(marketing,{ORNA_COMMERCIALIZATION_ENABLED:'true'})).text(),/Paddle\.Initialize/);
 for(const path of ['/api/products/orna/billing/v1/checkout','/api/products/orna/billing/v1/checkout/link','/api/products/orna/billing/v1/trial']){
  for(const method of ['GET','POST'])assert.equal((await check(path,{}, {method})).status,404);
 }
});

test('commercial features open without Paddle or purchase access; direct payment routes fail closed',async()=>{
 const env={ORNA_COMMERCIALIZATION_ENABLED:'true',ORNA_CHECKOUT_ENABLED:'false',BETTER_AUTH_SECRET:config.BETTER_AUTH_SECRET,AUTH_DB:{prepare(){assert.fail('disabled checkout must not access account DB');}},ASSETS:assets};
 const get=path=>worker.fetch(new Request(origin+path),env,{});
 const html=await (await get(subscription+'?plan=pro&_ptxn=txn_foreign')).text();
 assert.match(html,/data-live-billing/);
 assert.match(html,/data-checkout-enabled="false"/);
 assert.doesNotMatch(html,/orna-coming-soon\.js/);
 assert.match(await (await get(pricing)).text(),/billing-cta" disabled>Coming soon/);
 assert.match(await (await get(install)).text(),/Eligible accounts receive seven days of Orna Pro automatically/);
 for(const suffix of ['checkout','checkout/link','checkout/recover','checkout/abandon','subscription/portal','subscription/change','subscription/resume','subscription/preview','subscription/cancel','subscription/sync']){
  for(const method of ['GET','POST'])assert.equal((await worker.fetch(new Request(origin+'/api/products/orna/billing/v1/'+suffix,{method}),env,{})).status,404,suffix);
 }
});

test('purchase gate is explicit opt-in even if all Paddle configuration is ready',async()=>{
 const {checkoutEnabled}=await import('../src/products/orna/billing.mjs');
 const {createLiveCheckout,recoverLiveCheckout,resolveLivePaymentLink,abandonLiveCheckout}=await import('../src/products/orna/paddle-live-checkout.mjs');
 const {createLivePortal,previewLivePlanChange,applyLivePlanChange,resumeLiveSubscription}=await import('../src/products/orna/paddle-live-management.mjs');
 const env={...config,ORNA_CHECKOUT_ENABLED:'false',AUTH_DB:{prepare(){assert.fail('purchase gate must precede database access');}}};
 assert.equal(checkoutEnabled(env),false);
 assert.equal(checkoutEnabled({...env,ORNA_CHECKOUT_ENABLED:undefined}),false);
 assert.equal(checkoutEnabled({...env,ORNA_CHECKOUT_ENABLED:'true'}),true);
 assert.equal(checkoutEnabled({...env,ORNA_CHECKOUT_ENABLED:'true',ORNA_COMMERCIALIZATION_ENABLED:'false'}),false);
 for(const call of [()=>createLiveCheckout(env,'u','plus'),()=>recoverLiveCheckout(env,'u'),()=>resolveLivePaymentLink(env,'u','txn_a'),()=>abandonLiveCheckout(env,'u'),()=>createLivePortal(env,'u'),()=>previewLivePlanChange(env,'u','pro'),()=>applyLivePlanChange(env,'u',{}),()=>resumeLiveSubscription(env,'u')])await assert.rejects(call(),/disabled/);
});

test('deployment flags select beta registration and canonical paid pricing without Coming soon',async()=>{
 const {vars}=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 const env={...config,...vars,AUTH_DB:{prepare(sql){assert.match(sql,/orna_membership_cutover/);return {bind:()=>({first:async()=>({enforced:0,member:0})})};}},ASSETS:assets};
 const response=await worker.fetch(new Request(origin+pricing),env,{});
 assert.equal(response.status,200);
 const html=await response.text();
 const account=await worker.fetch(new Request(origin+'/api/account/config'),env,{});
 assert.equal((await account.json()).inviteRequired,vars.ACCOUNT_INVITE_ONLY==='true');
 if(vars.ORNA_CHECKOUT_ENABLED==='true'&&vars.ORNA_COMMERCIALIZATION_ENABLED==='true'){
  assert.doesNotMatch(html,/coming soon/i);
  assert.match(html,/href="\/console\/orna\/subscription\/\?plan=plus">Get Plus<\/a>/);
  assert.match(html,/href="\/console\/orna\/subscription\/\?plan=pro">Get Pro<\/a>/);
 }else assert.match(html,/disabled>Coming soon/);
});

test('published Pricing initializes public Retain without changing checkout or identity gates',async()=>{
 const env={...config,ASSETS:assets,AUTH_DB:{prepare(){assert.fail('Pricing must not access account DB');}}};
 const get=(suffix='',override={})=>worker.fetch(new Request(origin+pricing+suffix),{...env,...override},{});
 for(const query of ['', '?utm_medium=email', '?retain_check=1']){
  const result=await get(query),html=await result.text();
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.equal(result.headers.get('referrer-policy'),'no-referrer');
  assert.equal((html.match(/Paddle\.Initialize\(/g)||[]).length,1);
  assert.match(html,/Paddle\.Initialize\(\{\s*token:\s*"live_fixture",\s*\}\);/);
  assert.ok(html.indexOf('Paddle.Initialize(')<html.indexOf('</head>'));
  assert.match(html,/subscription\/\?plan=plus/);
  assert.doesNotMatch(html,/pwCustomer|Checkout\.open|pdl_live_apikey_fixture|fixture-live-signing-secret/);
 }
 const disabled=await (await get('',{ORNA_CHECKOUT_ENABLED:'false'})).text();
 assert.match(disabled,/Paddle\.Initialize\(/);
 assert.match(disabled,/disabled>Coming soon/);
 for(const query of ['?_ptxn=txn_foreign','?%5Fptxn=txn_foreign','?_PTXN=','?utm_source=x&_ptxn=txn_foreign']){
  const html=await (await get(query)).text();assert.doesNotMatch(html,/Paddle\.Initialize|live_fixture/);
  assert.match(html,/subscription\/\?plan=plus/);
 }
 for(const token of [undefined,'test_fixture','live_fixture" onload="x']){
  assert.doesNotMatch(await (await get('',{PADDLE_LIVE_CLIENT_TOKEN:token})).text(),/Paddle\.Initialize|live_fixture/);
 }
});

test('subscription page groups plan and billing details and offers a three-plan chooser without a normal refresh button',async()=>{
 const html=liveBillingPage(subscription,await readFile(new URL('../public/console/orna/subscription/index.html',import.meta.url),'utf8'),{checkout:true});
 assert.match(html,/<h2 class="subscription-section-title"[^>]*>Current plan<\/h2>/);
 assert.match(html,/<h2 class="subscription-section-title"[^>]*>Billing and payment<\/h2>/);
 assert.match(html,/<button id="billing-change"[^>]*>Change plan<\/button>/);
 assert.match(html,/<dialog id="billing-plan-dialog"/);
 for(const plan of ['free','plus','pro'])assert.match(html,new RegExp('name="target_plan" value="'+plan+'"'));
 assert.match(html,/<button id="billing-sync"[^>]*hidden>Recheck status<\/button>/);
 assert.doesNotMatch(html,/id="billing-cancel"|settings-description|settings-breadcrumb/);
});

test('current membership card has exactly one status and no redundant plan subtitle',async()=>{
 const html=liveBillingPage(subscription,await readFile(new URL('../public/console/orna/subscription/index.html',import.meta.url),'utf8'),{checkout:true});
 assert.match(html,/id="billing-status"/);
 assert.doesNotMatch(html,/id="billing-plan-kind"|id="billing-trial-badge"/);
});

test('subscription navigation actions use a shared link label and arrow',async()=>{
 const html=liveBillingPage(subscription,await readFile(new URL('../public/console/orna/subscription/index.html',import.meta.url),'utf8'),{checkout:true});
 assert.match(html,/class="subscription-link subscription-plan-link"/);
 assert.match(html,/class="subscription-link subscription-billing-row"/);
 assert.equal((html.match(/class="subscription-link-arrow"/g)||[]).length,2);
 assert.equal((html.match(/Choose your next plan\./g)||[]).length,1);
});
