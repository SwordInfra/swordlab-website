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
