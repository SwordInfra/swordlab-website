import test from 'node:test';
import assert from 'node:assert/strict';
import {liveConfiguration,checkLiveCatalog,liveCheckoutOptions,createLiveIpVerifier,verifyLiveWebhook} from '../src/products/orna/paddle-live.mjs';
const env={PADDLE_LIVE_API_KEY:'pdl_live_apikey_fixture',PADDLE_LIVE_CLIENT_TOKEN:'live_fixture',PADDLE_LIVE_PLUS_PRICE_ID:'pri_live_plus',PADDLE_LIVE_PRO_PRICE_ID:'pri_live_pro',PADDLE_LIVE_WEBHOOK_SECRET:'live-fixture-secret-long'};
const price=(id,amount)=>({id,status:'active',unit_price:{amount,currency_code:'USD'},billing_cycle:{interval:'month',frequency:1},trial_period:null,quantity:{minimum:1,maximum:1},tax_mode:'location'});
const response=data=>Response.json({data});
test('live config refuses sandbox credentials, duplicate or sandbox price IDs, missing secret',()=>{
 assert.equal(liveConfiguration(env).ready,true);
 for(const patch of [{PADDLE_LIVE_API_KEY:'pdl_sdbx_apikey_test'},{PADDLE_LIVE_CLIENT_TOKEN:'test_x'},{PADDLE_LIVE_PLUS_PRICE_ID:'pri_live_pro'},{PADDLE_LIVE_WEBHOOK_SECRET:undefined},{PADDLE_SANDBOX_PLUS_PRICE_ID:'pri_live_plus'}]) assert.equal(liveConfiguration({...env,...patch}).ready,false);
});
test('read-only catalog validates both live plans at the production host and redacts errors',async()=>{
 const calls=[];const fake=async(url,opt)=>{calls.push(url);assert.equal(opt.method,'GET');assert.equal(opt.redirect,'manual');assert.equal(opt.headers.Authorization,'Bearer '+env.PADDLE_LIVE_API_KEY);return response(url.endsWith('plus')?price('pri_live_plus','500'):price('pri_live_pro','1000'));};
 assert.deepEqual(await checkLiveCatalog(env,fake),{plus:{ok:true},pro:{ok:true}});
 assert.deepEqual(calls.sort(),['https://api.paddle.com/prices/pri_live_plus','https://api.paddle.com/prices/pri_live_pro']);
 assert.deepEqual(await checkLiveCatalog(env,async()=>response(price('pri_live_plus','999'))),{plus:{ok:false,error:'live_price_mismatch'},pro:{ok:false,error:'live_price_mismatch'}});
 assert.deepEqual(await checkLiveCatalog(env,async()=>new Response('sensitive provider details',{status:403})),{plus:{ok:false,error:'live_provider_forbidden'},pro:{ok:false,error:'live_provider_forbidden'}});
 assert.deepEqual(await checkLiveCatalog(env,async(url)=>response({...price(url.endsWith('plus')?'pri_live_plus':'pri_live_pro',url.endsWith('plus')?'500':'1000'),quantity:undefined})),{plus:{ok:false,error:'live_price_mismatch'},pro:{ok:false,error:'live_price_mismatch'}});
 assert.deepEqual(await checkLiveCatalog(env,async()=>new Response(null,{status:302,headers:{Location:'https://invalid.test'}})),{plus:{ok:false,error:'live_provider_unavailable'},pro:{ok:false,error:'live_provider_unavailable'}});
 let count=0;await checkLiveCatalog({...env,PADDLE_LIVE_API_KEY:'pdl_sdbx_apikey_x'},async()=>{count++;});assert.equal(count,0);
});
test('Paddle.js options use only live token and server-bound Paddle customer ID',()=>{
 assert.deepEqual(liveCheckoutOptions(env,null),{token:'live_fixture'});
 assert.deepEqual(liveCheckoutOptions(env,'ctm_bound'),{token:'live_fixture',pwCustomer:{id:'ctm_bound'}});
 assert.throws(()=>liveCheckoutOptions(env,'internal-user'),/identity/);
});
test('dynamic live IPv4 allowlist caches, refreshes and fails closed, rejecting malformed feed',async()=>{
 let now=0,calls=0,feed=['192.0.2.1/32'];const verifier=createLiveIpVerifier({now:()=>now,ttlMs:100,transport:async(url,opt)=>{calls++;assert.equal(url,'https://api.paddle.com/ips');assert.equal(opt.redirect,'manual');if(!feed)throw Error('network');return response({ipv4_cidrs:feed});}});
 assert.deepEqual(await Promise.all([verifier('192.0.2.1'),verifier('192.0.2.2')]),[true,false]);assert.equal(calls,2); // Worker requests cannot share an in-flight I/O promise
 assert.equal(await verifier('192.0.2.1'),true);assert.equal(calls,2);now=101;feed=['192.0.2.2/32'];assert.equal(await verifier('192.0.2.1'),false);assert.equal(await verifier('192.0.2.2'),true);assert.equal(calls,3);
 now=202;feed=null;await assert.rejects(verifier('192.0.2.2'),/allowlist/);now=303;feed=['0.0.0.0/0'];await assert.rejects(verifier('192.0.2.2'),/allowlist/);
 assert.equal(await verifier('192.0.2.1, 192.0.2.2'),false);
});
test('live webhook authentication requires trusted edge IP and raw signature, never forwarded headers',async()=>{
 const body='{"event_id":"evt_test"}',ts=Math.floor(Date.now()/1000);const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.PADDLE_LIVE_WEBHOOK_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);const mac=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(ts+':'+body));const sig='ts='+ts+';h1='+Buffer.from(mac).toString('hex');
 const make=(ip,signature=sig,raw=body)=>new Request('https://swordlab.dev/api/orna/live/paddle/webhook',{method:'POST',headers:{...(ip?{'CF-Connecting-IP':ip}:{}),'X-Forwarded-For':'192.0.2.1','Paddle-Signature':signature},body:raw});
 const allowed=async ip=>ip==='192.0.2.1';
 assert.deepEqual(await verifyLiveWebhook(make('192.0.2.1'),env,allowed),{event_id:'evt_test'});
 await assert.rejects(verifyLiveWebhook(make(null),env,allowed),/source/);
 await assert.rejects(verifyLiveWebhook(make('192.0.2.2'),env,allowed),/source/);
 await assert.rejects(verifyLiveWebhook(make('192.0.2.1',sig,body+' '),env,allowed),/signature/);
 await assert.rejects(verifyLiveWebhook(make('192.0.2.1',sig,'x'.repeat(1048577)),env,allowed),/body/);
});
