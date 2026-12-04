import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {createSandboxCheckout,processSandboxWebhook,verifyPaddleSignature,sandboxStatus,sandboxPageRequest,checkSandboxCatalog,recoverSandboxCheckout,previewSandboxPlanChange,applySandboxPlanChange,createSandboxPortal,syncSandboxSubscription} from '../src/products/orna/paddle-sandbox.mjs';
import worker from '../src/index.mjs';

const secret='sandbox-webhook-test-secret';
const envConfig={PADDLE_SANDBOX_API_KEY:'pdl_sdbx_apikey_test',PADDLE_SANDBOX_CLIENT_TOKEN:'test_example',PADDLE_SANDBOX_PLUS_PRICE_ID:'pri_plus',PADDLE_SANDBOX_PRO_PRICE_ID:'pri_pro',PADDLE_SANDBOX_WEBHOOK_SECRET:secret};
const now=Date.now();
const sign=async(body,ts=Math.floor(Date.now()/1000))=>{
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const mac=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(ts+':'+body));
  return 'ts='+ts+';h1='+Array.from(new Uint8Array(mac),x=>x.toString(16).padStart(2,'0')).join('');
};
const webhook=async(event,signature)=>{const body=JSON.stringify(event);return new Request('https://swordlab.dev/api/orna/sandbox/paddle/webhook',{method:'POST',headers:{'Paddle-Signature':signature??await sign(body)},body});};
test('raw webhook signature verification rejects tampering and stale timestamps',async()=>{
  const body='{"event_id":"evt_1"}',sig=await sign(body);
  assert.equal(await verifyPaddleSignature(new TextEncoder().encode(body),sig,secret),true);
  assert.equal(await verifyPaddleSignature(new TextEncoder().encode(body+' '),sig,secret),false);
  assert.equal(await verifyPaddleSignature(new TextEncoder().encode(body),await sign(body,Math.floor(Date.now()/1000)-301),secret),false);
  assert.equal(await verifyPaddleSignature(new TextEncoder().encode(body),'ts=0;h1=bad',secret),false);
});
test('sandbox checkout and verified reconciliation never write production entitlements',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'paddle'},compatibilityDate:'2026-11-28'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),env={...envConfig,AUTH_DB:db};
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0015_orna_paddle_sandbox.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const id of ['a','b'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(id,id,id+'@example.test',now,now).run();
    let createCount=0,attempt,providerStatus='active',updated=now,price='pri_plus',transactionStatus='completed';
    const txn=()=>({id:'txn_test',status:transactionStatus,collection_mode:'automatic',currency_code:'USD',customer_id:'ctm_test',subscription_id:'sub_test',custom_data:{orna_sandbox_attempt:attempt},items:[{price:{id:'pri_plus'},quantity:1}]});
    const sub=()=>({id:'sub_test',customer_id:'ctm_test',status:providerStatus,collection_mode:'automatic',currency_code:'USD',items:[{price:{id:price},quantity:1}],updated_at:new Date(updated).toISOString(),current_billing_period:providerStatus==='canceled'?null:{starts_at:new Date(now-1000).toISOString(),ends_at:new Date(now+86400000).toISOString()},scheduled_change:null});
    const fake=async(url,options={})=>{
      const u=new URL(url);assert.equal(u.origin,'https://sandbox-api.paddle.com');
      assert.equal(options.headers.Authorization,'Bearer '+envConfig.PADDLE_SANDBOX_API_KEY);
      let data;
      if(u.pathname==='/prices/pri_plus')data={id:'pri_plus',status:'active',unit_price:{amount:'500',currency_code:'USD'},billing_cycle:{interval:'month',frequency:1},trial_period:null};
      else if(u.pathname==='/transactions'&&options.method==='POST'){
        createCount++;const body=JSON.parse(options.body);assert.deepEqual(body.items,[{price_id:'pri_plus',quantity:1}]);assert.equal(body.collection_mode,'automatic');assert.equal(body.customer_id,undefined);assert.equal(body.custom_data.user_id,undefined);assert.equal(body.checkout,undefined);
        attempt=body.custom_data.orna_sandbox_attempt;data={id:'txn_test'};
      }else if(u.pathname==='/transactions/txn_test')data=txn();
      else if(u.pathname==='/subscriptions/sub_test')data=sub();
      else assert.fail('unexpected request '+u.pathname);
      return Response.json({data});
    };
    // Explicit provider rejection releases its reservation; ambiguous network
    // failure retains it until the operator checks the provider transaction list.
    const priceFixture=async(url,options)=>{
      if(new URL(url).pathname.startsWith('/prices/'))return fake(url,options);
      return Response.json({error:{code:'transaction_checkout_url_domain_is_not_approved',detail:'private provider payload'}},{status:400});
    };
    await assert.rejects(createSandboxCheckout(env,'b','plus',priceFixture),/sandbox_checkout_domain_not_approved/);
    assert.equal((await sandboxStatus(env,'b')).checkout,null);
    const timeout=async(url,options)=>{
      if(new URL(url).pathname.startsWith('/prices/'))return fake(url,options);
      throw new DOMException('timeout','TimeoutError');
    };
    await assert.rejects(createSandboxCheckout(env,'b','plus',timeout),/sandbox_provider_timeout/);
    assert.equal((await sandboxStatus(env,'b')).checkout.status,'creating');
    await assert.rejects(recoverSandboxCheckout(env,'b',async()=>assert.fail('too early')),/sandbox_recovery_too_early/);
    await db.prepare('UPDATE orna_paddle_sandbox_checkout SET created_at=? WHERE user_id=?').bind(Date.now()-180000,'b').run();
    const list=async(url,options)=>{
      assert.equal(options.method,'GET');assert.equal(new URL(url).pathname,'/transactions');
      assert.ok(new URL(url).searchParams.has('created_at[GTE]'));
      return Response.json({data:[],meta:{pagination:{has_more:false}}});
    };
    await assert.rejects(recoverSandboxCheckout(env,'b',async()=>Response.json({data:[],meta:{}})),/sandbox_recovery_unresolved/);
    const recoverURL='https://swordlab.dev/admin/orna/preview/paddle/recover';
    const sameOrigin='https://swordlab.dev';
    assert.equal((await sandboxPageRequest(new Request(recoverURL,{method:'POST',headers:{origin:sameOrigin}}),env,null,list)).status,401);
    assert.equal((await sandboxPageRequest(new Request(recoverURL,{method:'POST',headers:{origin:'https://evil.test'}}),env,'b',list)).status,403);
    assert.equal((await sandboxPageRequest(new Request(recoverURL),env,'b',list)).status,405);
    await assert.rejects(recoverSandboxCheckout(env,'b',async()=>Response.json({data:[{id:'txn_page'}],meta:{pagination:{has_more:true}}})),/sandbox_recovery_unresolved/);

    assert.equal((await sandboxStatus(env,'b')).checkout.status,'creating');
    assert.deepEqual(await recoverSandboxCheckout(env,'b',list),{result:'cleared'});
    assert.equal((await sandboxStatus(env,'b')).checkout,null);
    await assert.rejects(createSandboxCheckout(env,'b','plus',timeout),/sandbox_provider_timeout/);
    await db.prepare('UPDATE orna_paddle_sandbox_checkout SET created_at=? WHERE user_id=?').bind(Date.now()-180000,'b').run();
    const reserved=await db.prepare('SELECT attempt_id FROM orna_paddle_sandbox_checkout WHERE user_id=?').bind('b').first();
    const match={id:'txn_recovered',status:'draft',collection_mode:'automatic',currency_code:'USD',custom_data:{orna_sandbox_attempt:reserved.attempt_id},items:[{price:{id:'pri_plus'},quantity:1}],subscription_id:null};
    await assert.rejects(recoverSandboxCheckout(env,'b',async()=>Response.json({data:[{...match,status:'completed'}],meta:{pagination:{has_more:false}}})),/sandbox_recovery_unresolved/);
    await assert.rejects(recoverSandboxCheckout(env,'b',async()=>Response.json({data:[match,{...match,id:'txn_duplicate'}],meta:{pagination:{has_more:false}}})),/sandbox_recovery_unresolved/);
    assert.deepEqual(await recoverSandboxCheckout(env,'b',async()=>Response.json({data:[match],meta:{pagination:{has_more:false}}})),{result:'recovered'});
    assert.equal((await sandboxStatus(env,'b')).checkout.transaction_id,'txn_recovered');
    await db.prepare('DELETE FROM orna_paddle_sandbox_checkout WHERE user_id=?').bind('b').run();
    assert.equal((await sandboxStatus(env,'a')).ready,true);
    assert.equal((await sandboxStatus({...env,PADDLE_SANDBOX_WEBHOOK_SECRET:undefined},'a')).ready,false);
    await assert.rejects(createSandboxCheckout({...env,PADDLE_SANDBOX_API_KEY:'pdl_live_apikey_no'},'a','plus',fake),/configuration/);
    await assert.rejects(createSandboxCheckout(env,'a','free',fake),/plan/);
    const checkout=await createSandboxCheckout(env,'a','plus',fake);assert.equal(checkout.transaction_id,'txn_test');
    assert.equal((await createSandboxCheckout(env,'a','plus',fake)).transaction_id,'txn_test');
    assert.equal(createCount,1);
    assert.equal((await sandboxStatus(env,'b')).checkout,null);
    await assert.rejects(createSandboxCheckout(env,'a','pro',fake),/existing_checkout/);
    const completed={event_id:'evt_1',event_type:'transaction.completed',data:{id:'txn_test'}};
    const invalid=await processSandboxWebhook(await webhook(completed,'ts=0;h1=bad'),env,fake);assert.equal(invalid.status,401);
    transactionStatus='paid';assert.equal((await processSandboxWebhook(await webhook(completed),env,fake)).status,503);
    transactionStatus='completed';assert.equal((await processSandboxWebhook(await webhook(completed),env,fake)).status,200);
    assert.equal((await sandboxStatus(env,'a')).checkout.status,'active');
    assert.equal((await processSandboxWebhook(await webhook(completed),env,async()=>assert.fail('duplicate fetched'))).status,200);
    updated++;providerStatus='past_due';assert.equal((await processSandboxWebhook(await webhook({event_id:'evt_2',event_type:'subscription.past_due',data:{id:'sub_test'}}),env,fake)).status,200);
    assert.equal((await sandboxStatus(env,'a')).checkout.status,'past_due');
    updated++;providerStatus='active';price='pri_pro';assert.equal((await processSandboxWebhook(await webhook({event_id:'evt_3',event_type:'subscription.updated',data:{id:'sub_test'}}),env,fake)).status,200);
    assert.equal((await sandboxStatus(env,'a')).checkout.effective_plan,'pro');
    updated--;providerStatus='past_due';assert.equal((await processSandboxWebhook(await webhook({event_id:'evt_stale',event_type:'subscription.updated',data:{id:'sub_test'}}),env,fake)).status,200);
    assert.equal((await sandboxStatus(env,'a')).checkout.status,'active');
    updated+=2;providerStatus='canceled';assert.equal((await processSandboxWebhook(await webhook({event_id:'evt_4',event_type:'subscription.canceled',data:{id:'sub_test'}}),env,fake)).status,200);
    assert.equal((await sandboxStatus(env,'a')).checkout.effective_plan,'free');
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_subscriptions').first()).n,0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_trials').first()).n,0);
    const page=await sandboxPageRequest(new Request('https://swordlab.dev/admin/orna/preview/paddle/'),env,'a');assert.equal(page.status,200);assert.match(await page.text(),/Sandbox/);
    assert.equal((await sandboxPageRequest(new Request('https://swordlab.dev/admin/orna/preview/paddle/status'),env,null)).status,401);
    const blocked=await worker.fetch(new Request('https://swordlab.dev/admin/orna/preview/paddle/'),{...env,ADMIN_ACCESS_TEAM_DOMAIN:'https://test.cloudflareaccess.com',ADMIN_ACCESS_AUD:'a'.repeat(64)},{});assert.equal(blocked.status,403);
    const hook=await worker.fetch(await webhook(completed),{AUTH_DB:db},{});assert.equal(hook.status,503);
    assert.equal((await worker.fetch(await webhook(completed),{...env},{})).status,200);
    assert.equal((await worker.fetch(new Request('https://swordlab.dev/api/products/orna/billing/v1/checkout',{method:'POST'}),env,{})).status,404);
  }finally{await mf.dispose();}
});

test('catalog diagnostics distinguish denied, missing and transient provider responses without leaking payloads',async()=>{
  const fixture=(plan,amount)=>({id:'pri_'+plan,status:'active',unit_price:{amount,currency_code:'USD'},billing_cycle:{interval:'month',frequency:1},trial_period:null});
  const response=(status,code)=>Response.json({error:{code,detail:'DO NOT EXPOSE private information'},meta:{request_id:'request-private'}},{status});
  for(const [status,code,expected] of [[403,'forbidden','sandbox_price_permission_denied'],[403,'invalid_token','sandbox_api_key_rejected'],[404,'not_found','sandbox_price_not_found'],[429,'too_many_requests','sandbox_provider_rate_limited'],[503,'service_unavailable','sandbox_provider_unavailable']]){
    const result=await checkSandboxCatalog(envConfig,async()=>response(status,code));
    assert.equal(result.plus.error,expected);
    assert.equal(result.pro.error,expected);
    assert.doesNotMatch(JSON.stringify(result),/DO NOT EXPOSE|request-private|apikey/);
  }
  const checked=await checkSandboxCatalog(envConfig,async url=>Response.json({data:new URL(url).pathname.endsWith('pri_plus')?fixture('plus','500'):fixture('pro','1000')}));
  assert.deepEqual(checked,{plus:{ok:true},pro:{ok:true}});
  const mismatch=await checkSandboxCatalog(envConfig,async()=>Response.json({data:fixture('plus','501')}));
  assert.equal(mismatch.plus.error,'sandbox_price_mismatch');
  const network=await checkSandboxCatalog(envConfig,async()=>{throw new DOMException('private message','TimeoutError');});
  assert.equal(network.plus.error,'sandbox_provider_timeout');
  const invalid=await checkSandboxCatalog(envConfig,async()=>Response.json({data:null}));
  assert.equal(invalid.plus.error,'sandbox_provider_response');
});

test('catalog uses real Workers fetch with deployment compatibility date and refuses redirects without forwarding credentials',async()=>{
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  const calls=[];
  let redirectPlus=false;
  const fixture=(plan,amount)=>({id:'pri_'+plan,status:'active',unit_price:{amount,currency_code:'USD'},billing_cycle:{interval:'month',frequency:1},trial_period:null});
  const mf=new Miniflare(convertV4MiniflareOptions({
    compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,
    bindings:envConfig,
    modules:[
      {type:'ESModule',path:'paddle-runtime-test.mjs',contents:'import {checkSandboxCatalog} from "./src/products/orna/paddle-sandbox.mjs"; export default {async fetch(request,env){return Response.json(await checkSandboxCatalog(env));}}'},
      {type:'ESModule',path:'src/products/orna/paddle-sandbox.mjs',contents:await readFile(new URL('../src/products/orna/paddle-sandbox.mjs',import.meta.url),'utf8')},
      {type:'ESModule',path:'src/products/orna/paddle-signature.mjs',contents:await readFile(new URL('../src/products/orna/paddle-signature.mjs',import.meta.url),'utf8')},
      {type:'ESModule',path:'src/products/orna/billing.mjs',contents:await readFile(new URL('../src/products/orna/billing.mjs',import.meta.url),'utf8')},
      {type:'ESModule',path:'src/products/orna/cloud-retention.mjs',contents:await readFile(new URL('../src/products/orna/cloud-retention.mjs',import.meta.url),'utf8')}
    ],
    outboundService:async request=>{
      const url=new URL(request.url);calls.push(url.origin+url.pathname);
      assert.equal(url.origin,'https://sandbox-api.paddle.com');
      assert.equal(request.headers.get('Authorization'),'Bearer '+envConfig.PADDLE_SANDBOX_API_KEY);
      if(url.pathname==='/prices/pri_plus'&&redirectPlus)return new Response(null,{status:302,headers:{Location:'https://redirect.invalid/steal'}});
      return Response.json({data:url.pathname==='/prices/pri_plus'?fixture('plus','500'):fixture('pro','1000')});
    }
  }));
  try{
    assert.deepEqual(await (await mf.dispatchFetch('https://test.invalid/')).json(),{plus:{ok:true},pro:{ok:true}});
    assert.deepEqual(calls.sort(),['https://sandbox-api.paddle.com/prices/pri_plus','https://sandbox-api.paddle.com/prices/pri_pro']);
    calls.length=0;redirectPlus=true;
    assert.deepEqual(await (await mf.dispatchFetch('https://test.invalid/')).json(),{plus:{ok:false,error:'sandbox_provider_unexpected_redirect'},pro:{ok:true}});
    assert.deepEqual(calls.sort(),['https://sandbox-api.paddle.com/prices/pri_plus','https://sandbox-api.paddle.com/prices/pri_pro']);
  }finally{await mf.dispose();}
});


test('sandbox management: authenticated portal, quoted two-way changes, failure, cancellation and sync',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'management'},compatibilityDate:'2026-11-28'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),env={...envConfig,AUTH_DB:db};
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0015_orna_paddle_sandbox.sql','0016_orna_paddle_sandbox_management.sql','0018_orna_paddle_sandbox_downgrade.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const user of ['a','b'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',now,now).run();
    await db.prepare("INSERT INTO orna_paddle_sandbox_checkout(user_id,attempt_id,requested_plan,transaction_id,customer_id,subscription_id,plan,status,period_start_at,period_end_at,provider_updated_at,created_at) VALUES ('a','attempt','plus','txn_test','ctm_test','sub_test','plus','active',?,?,?,?)").bind(now-1000,now+86400000,now,now).run();
    let plan='plus',version=now,status='active',scheduled=null,charge='250',fail=false,uncertain=false,patches=0,unsafePortal=false,periodEnd=now+86400000,previewOverride={},missingActualId=false;
    const priceId=p=>'pri_'+p;
    const snapshot=(p=plan)=>({id:'sub_test',customer_id:'ctm_test',status,collection_mode:'automatic',currency_code:'USD',items:[{price:{id:priceId(p)},quantity:1}],updated_at:new Date(version).toISOString(),current_billing_period:status==='canceled'?null:{starts_at:new Date(now-1000).toISOString(),ends_at:new Date(periodEnd).toISOString()},scheduled_change:scheduled});
    const provider=async(url,options={})=>{
      const u=new URL(url);assert.equal(u.origin,'https://sandbox-api.paddle.com');
      assert.equal(options.headers.Authorization,'Bearer '+envConfig.PADDLE_SANDBOX_API_KEY);
      const body=options.body?JSON.parse(options.body):null;
      if(u.pathname==='/customers/ctm_test/portal-sessions'){
        assert.deepEqual(body,{subscription_ids:['sub_test']});
        return Response.json({data:{customer_id:'ctm_test',urls:{general:{overview:unsafePortal?'https://customer-portal.paddle.com/cpl_example?token=fixture':'https://sandbox-customer-portal.paddle.com/cpl_example?token=fixture'}}}});
      }
      if(u.pathname.startsWith('/prices/')){const p=u.pathname.endsWith('plus')?'plus':'pro';return Response.json({data:{id:priceId(p),status:'active',unit_price:{amount:p==='plus'?'500':'1000',currency_code:'USD'},billing_cycle:{interval:'month',frequency:1},trial_period:null}});}
      assert.ok(u.pathname==='/subscriptions/sub_test'||u.pathname==='/subscriptions/sub_test/preview');
      if(options.method==='GET'){const data=snapshot();if(missingActualId)delete data.id;return Response.json({data});}
      assert.equal(options.method,'PATCH');
      const target=body.items[0].price_id.slice(4);assert.deepEqual(body,{items:[{price_id:priceId(target),quantity:1}],proration_billing_mode:target==='plus'||body.proration_billing_mode==='do_not_bill'?'do_not_bill':'prorated_immediately',on_payment_failure:'prevent_change'});
      if(u.pathname.endsWith('/preview')){
        // Paddle's documented SubscriptionPreview has no top-level ID.
        const {id: omitted,...projected}=snapshot(target);
        return Response.json({data:{...projected,immediate_transaction:body.proration_billing_mode==='do_not_bill'?null:{},update_summary:body.proration_billing_mode==='do_not_bill'?null:{result:{action:'charge',amount:charge,currency_code:'USD'}},...previewOverride}});
      }
      patches++;
      if(uncertain)throw new DOMException('lost response','TimeoutError');
      if(fail)return Response.json({error:{code:'subscription_payment_failed'}},{status:400});
      plan=target;version++;return Response.json({data:snapshot()});
    };
    await assert.rejects(createSandboxPortal(env,'b',provider),/sandbox_subscription_required/);
    assert.equal((await createSandboxPortal(env,'a',provider)).url,'https://sandbox-customer-portal.paddle.com/cpl_example?token=fixture');
    unsafePortal=true;await assert.rejects(createSandboxPortal(env,'a',provider),/sandbox_portal_response/);unsafePortal=false;
    const quote=await previewSandboxPlanChange(env,'a','pro',provider);
    assert.equal(quote.amount_cents,250);assert.equal(quote.action,'charge');assert.equal(quote.from,'plus');assert.equal(quote.to,'pro');assert.equal(patches,0);
    assert.equal((await sandboxStatus(env,'a')).checkout.plan,'plus');
    for(const override of [{id:'sub_other'},{customer_id:'ctm_other'},{items:[{price:{id:'pri_plus'},quantity:1}]},{updated_at:'bad'},{update_summary:null}]){
      previewOverride=override;
      await assert.rejects(previewSandboxPlanChange(env,'a','pro',provider),/sandbox_preview_response/);
    }
    previewOverride={};
    missingActualId=true;
    await assert.rejects(previewSandboxPlanChange(env,'a','pro',provider),/sandbox_subscription_mismatch/);
    missingActualId=false;
    assert.equal(patches,0);
    assert.equal((await db.prepare('SELECT count(*) AS n FROM orna_paddle_sandbox_changes').first()).n,0);
    charge='251';await assert.rejects(applySandboxPlanChange(env,'a',quote,provider),/sandbox_quote_changed/);assert.equal(patches,0);
    charge='250';fail=true;await assert.rejects(applySandboxPlanChange(env,'a',quote,provider),/sandbox_/);assert.equal((await sandboxStatus(env,'a')).checkout.plan,'plus');
    fail=false;assert.equal((await applySandboxPlanChange(env,'a',quote,provider)).plan,'pro');
    assert.equal((await sandboxStatus(env,'a')).checkout.effective_plan,'pro');
    await assert.rejects(applySandboxPlanChange(env,'a',quote,provider),/sandbox_/);
    const down=await previewSandboxPlanChange(env,'a','plus',provider);assert.equal(down.action,'none');assert.equal(down.amount_cents,0);assert.equal(down.effective_at,periodEnd);
    assert.equal((await applySandboxPlanChange(env,'a',down,provider)).plan,'plus');
    assert.equal((await sandboxStatus(env,'a')).checkout.effective_plan,'pro');
    assert.equal((await sandboxStatus(env,'a')).checkout.pending_plan,'plus');
    assert.equal((await syncSandboxSubscription(env,'a',provider)).effective_plan,'pro');
    const undo=await previewSandboxPlanChange(env,'a','pro',provider);assert.equal(undo.action,'none');assert.equal(undo.amount_cents,0);
    assert.equal((await applySandboxPlanChange(env,'a',undo,provider)).effective_plan,'pro');
    assert.equal((await sandboxStatus(env,'a')).checkout.pending_plan,null);
    const again=await previewSandboxPlanChange(env,'a','plus',provider);
    await applySandboxPlanChange(env,'a',again,provider);
    assert.equal((await sandboxStatus(env,'a')).checkout.effective_plan,'pro');
    // Simulate reaching the original period boundary without waiting a month.
    await db.prepare('UPDATE orna_paddle_sandbox_checkout SET downgrade_effective_at=? WHERE user_id=?').bind(Date.now()-1,'a').run();
    assert.equal((await sandboxStatus(env,'a')).checkout.effective_plan,'plus');

    scheduled={action:'cancel'};version++;assert.equal((await syncSandboxSubscription(env,'a',provider)).cancel_at_period_end,true);
    await assert.rejects(previewSandboxPlanChange(env,'a','pro',provider),/sandbox_change_not_available/);
    scheduled=null;version++;status='past_due';assert.equal((await syncSandboxSubscription(env,'a',provider)).effective_plan,'free');
    status='active';version++;assert.equal((await syncSandboxSubscription(env,'a',provider)).effective_plan,'plus');
    const next=await previewSandboxPlanChange(env,'a','pro',provider);uncertain=true;await assert.rejects(applySandboxPlanChange(env,'a',next,provider),/sandbox_provider_timeout/);
    uncertain=false;await assert.rejects(applySandboxPlanChange(env,'a',next,provider),/sandbox_change_pending/);
    plan='pro';version++;await syncSandboxSubscription(env,'a',provider);
    assert.equal((await db.prepare('SELECT count(*) AS n FROM orna_paddle_sandbox_changes').first()).n,1);
    await db.prepare('UPDATE orna_paddle_sandbox_changes SET created_at=? WHERE user_id=?').bind(Date.now()-180000,'a').run();
    await syncSandboxSubscription(env,'a',provider);
    const back=await previewSandboxPlanChange(env,'a','plus',provider);assert.equal((await applySandboxPlanChange(env,'a',back,provider)).plan,'plus');
    periodEnd+=30*86400000;version++;assert.equal((await processSandboxWebhook(await webhook({event_id:'evt_renewal',event_type:'subscription.updated',data:{id:'sub_test'}}),env,provider)).status,200);
    assert.equal((await sandboxStatus(env,'a')).checkout.period_end_at,periodEnd);
    status='canceled';version++;assert.equal((await syncSandboxSubscription(env,'a',provider)).effective_plan,'free');
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_subscriptions').first()).n,0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_trials').first()).n,0);
    const root='https://swordlab.dev/admin/orna/preview/paddle/';
    assert.equal((await sandboxPageRequest(new Request(root+'portal',{method:'POST'}),env,null,provider)).status,401);
    assert.equal((await sandboxPageRequest(new Request(root+'portal',{method:'POST',headers:{origin:'https://evil.test'}}),env,'a',provider)).status,403);
    for(const op of ['portal','sync','change-preview','change-plan']){
      assert.equal((await worker.fetch(new Request(root+op,{method:'POST',headers:{origin:'https://swordlab.dev'}}),{...env,ADMIN_ACCESS_TEAM_DOMAIN:'https://test.cloudflareaccess.com',ADMIN_ACCESS_AUD:'a'.repeat(64)},{})).status,403);
      assert.equal((await sandboxPageRequest(new Request(root+op),env,'a',provider)).status,405);
    }
    assert.equal((await sandboxPageRequest(new Request(root+'change-plan',{method:'POST',headers:{origin:'https://swordlab.dev','Content-Type':'application/json'},body:JSON.stringify({quote:back,confirm:false})}),env,'a',provider)).status,400);
  }finally{await mf.dispose();}
});
