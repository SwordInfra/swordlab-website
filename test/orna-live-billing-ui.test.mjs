import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../src/index.mjs';
import {liveBillingPage} from '../src/products/orna/live-billing-ui.mjs';
const config={BETTER_AUTH_SECRET:'billing-test-secret-at-least-32-bytes',ORNA_COMMERCIALIZATION_ENABLED:'true',PADDLE_LIVE_API_KEY:'pdl_live_apikey_fixture',PADDLE_LIVE_CLIENT_TOKEN:'live_fixture',PADDLE_LIVE_PLUS_PRICE_ID:'pri_live_plus',PADDLE_LIVE_PRO_PRICE_ID:'pri_live_pro',PADDLE_LIVE_WEBHOOK_SECRET:'fixture-live-signing-secret'};
const origin='https://swordlab.dev';
const pricing='/products/orna/pricing/',subscription='/console/orna/subscription/',install='/products/orna/download/';
const assets={fetch:async request=>{const path=new URL(request.url).pathname;return new Response(await readFile(new URL('../public'+path+'index.html',import.meta.url),'utf8'),{headers:{'content-type':'text/html; charset=utf-8',etag:'old','cache-control':'public, max-age=3600'}});}};
test('live UI is selected by server gate and complete live configuration, not query or client preference',async()=>{
 for(const path of [pricing,subscription,install]){
  for(const env of [{},{...config,ORNA_COMMERCIALIZATION_ENABLED:'false'},{...config,PADDLE_LIVE_WEBHOOK_SECRET:undefined}]){
   const res=await worker.fetch(new Request(origin+path+'?live=true&plan=pro'),{...env,ASSETS:assets},{});
   assert.equal(res.status,200);const html=await res.text();assert.match(html,/Coming soon|coming soon/);assert.doesNotMatch(html,/orna-live-billing\.js|data-live-billing|Get Plus|Get Pro/);
  }
  const res=await worker.fetch(new Request(origin+path),{...config,ASSETS:assets,AUTH_DB:{}},{});
  assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(res.headers.get('etag'),null);
  const html=await res.text();assert.doesNotMatch(html,/Coming soon|trial is coming soon|pdl_live_apikey_fixture|live_fixture|fixture-live-signing-secret|orna-coming-soon\.js/);
  assert.match(html,path===pricing?/subscription\/\?plan=plus/:path===install?/Start 7-day Pro trial/:/orna-live-billing\.js/);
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
