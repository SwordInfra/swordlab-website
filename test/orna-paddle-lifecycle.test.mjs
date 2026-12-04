import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import * as sandbox from '../src/products/orna/paddle-sandbox.mjs';

const config={PADDLE_SANDBOX_API_KEY:'pdl_sdbx_apikey_fixture',PADDLE_SANDBOX_CLIENT_TOKEN:'test_fixture',PADDLE_SANDBOX_PLUS_PRICE_ID:'pri_plus',PADDLE_SANDBOX_PRO_PRICE_ID:'pri_pro',PADDLE_SANDBOX_WEBHOOK_SECRET:'sandbox-lifecycle-secret'};
const hour=3600000,day=24*hour;
const now=Date.now(),boundary=now-1000;
const event=async(eventId,type,user,fields={})=>{
  const body=JSON.stringify({event_id:eventId,event_type:type,data:{id:'sub_'+user,...fields}});
  const ts=Math.floor(Date.now()/1000),encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(config.PADDLE_SANDBOX_WEBHOOK_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const mac=await crypto.subtle.sign('HMAC',key,encoder.encode(ts+':'+body));
  const signature='ts='+ts+';h1='+Buffer.from(mac).toString('hex');
  return new Request('https://swordlab.dev'+sandbox.paddleSandboxWebhook,{method:'POST',headers:{'Paddle-Signature':signature},body});
};
async function setup(){
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'lifecycle'},compatibilityDate:'2026-11-28'}));
  try{
    const db=await mf.getD1Database('AUTH_DB');
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0015_orna_paddle_sandbox.sql','0016_orna_paddle_sandbox_management.sql','0018_orna_paddle_sandbox_downgrade.sql','0020_orna_paddle_sandbox_reconcile.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const user of ['a','b','c','d'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',now,now).run();
    for(const [user,status,plan,start,end,marker] of [
      ['a','active','plus',boundary-30*day,boundary,boundary],
      ['b','active','pro',now-day,now+day,null],
      ['c','canceled','plus',null,null,null],
      ['d','awaiting_payment',null,null,null,null]
    ]){
      await db.prepare('INSERT INTO orna_paddle_sandbox_checkout(user_id,attempt_id,requested_plan,transaction_id,customer_id,subscription_id,plan,status,period_start_at,period_end_at,provider_updated_at,created_at,downgrade_effective_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(user,'attempt_'+user,'plus','txn_'+user,user==='d'?null:'ctm_'+user,user==='d'?null:'sub_'+user,plan,status,start,end,now-2000,now-30*day,marker).run();
    }
    return {mf,db,env:{...config,AUTH_DB:db}};
  }catch(e){await mf.dispose();throw e;}
}
const snapshot=(user,{plan='plus',status='active',start=boundary,end=boundary+30*day,updated=now,scheduled=null}={})=>({
  id:'sub_'+user,customer_id:'ctm_'+user,status,collection_mode:'automatic',currency_code:'USD',
  items:[{price:{id:'pri_'+plan},quantity:1}],updated_at:new Date(updated).toISOString(),
  current_billing_period:status==='canceled'?null:{starts_at:new Date(start).toISOString(),ends_at:new Date(end).toISOString()},scheduled_change:scheduled
});
test('renewal and payment recovery require authoritative state; periodic reconciliation repairs missed events without touching production',async()=>{
  const {mf,db,env}=await setup();
  try{
    let a=snapshot('a',{start:boundary-30*day,end:boundary,updated:now-2000});
    let b=snapshot('b',{plan:'pro',start:now-day,end:now+day,updated:now-2000});
    let failB=true,calls=[];
    const provider=async(url,options)=>{
      const u=new URL(url);assert.equal(u.origin,'https://sandbox-api.paddle.com');
      assert.equal(options.method,'GET');assert.equal(options.headers.Authorization,'Bearer '+config.PADDLE_SANDBOX_API_KEY);
      calls.push(u.pathname);
      if(u.pathname==='/subscriptions/sub_a')return Response.json({data:a});
      if(u.pathname==='/subscriptions/sub_b')return failB?Response.json({error:{code:'service_unavailable'}},{status:503}):Response.json({data:b});
      assert.fail('Unexpected provider request '+u.pathname);
    };
    const status=async user=>(await sandbox.sandboxStatus(env,user)).checkout;
    // A simulated renewed event cannot extend a period or grant Pro.
    assert.equal((await status('a')).effective_plan,'free');
    assert.equal((await sandbox.processSandboxWebhook(await event('evt_simulated','subscription.updated','a',{status:'active',current_billing_period:{starts_at:new Date(boundary).toISOString(),ends_at:new Date(boundary+30*day).toISOString()}}),env,provider)).status,200);
    assert.equal((await status('a')).effective_plan,'free');

    a=snapshot('a');calls=[];
    // Missed renewal; the provider has actually advanced the period.
    const runs=await Promise.all([sandbox.reconcileSandboxSubscriptions(env,provider,now),sandbox.reconcileSandboxSubscriptions(env,provider,now)]);
    assert.equal(runs.reduce((n,r)=>n+r.checked,0),2);
    assert.equal(runs.reduce((n,r)=>n+r.succeeded,0),1);
    assert.equal(runs.reduce((n,r)=>n+r.failed,0),1);
    assert.deepEqual(calls.sort(),['/subscriptions/sub_a','/subscriptions/sub_b']);
    assert.equal((await status('a')).effective_plan,'plus');
    assert.equal((await status('a')).pending_plan,null);
    assert.equal((await status('a')).period_end_at,boundary+30*day);
    assert.equal((await status('b')).effective_plan,'pro');
    assert.equal((await status('d')).status,'awaiting_payment');

    calls=[];
    assert.equal((await sandbox.reconcileSandboxSubscriptions(env,provider,now+1)).checked,0);
    assert.deepEqual(calls,[]);
    failB=false;
    b=snapshot('b',{plan:'pro',status:'past_due',start:now-day,end:now+day,updated:now+1});
    assert.equal((await sandbox.reconcileSandboxSubscriptions(env,provider,now+hour+1)).succeeded,2);
    assert.equal((await status('b')).status,'past_due');
    assert.equal((await status('b')).effective_plan,'free');

    b=snapshot('b',{plan:'pro',updated:now+2});
    const recovered=()=>event('evt_recovered','subscription.updated','b');
    assert.equal((await sandbox.processSandboxWebhook(await recovered(),env,provider)).status,200);
    assert.equal((await status('b')).effective_plan,'pro');
    assert.equal((await sandbox.processSandboxWebhook(await recovered(),env,async()=>assert.fail('replay fetched provider'))).status,200);
    // A late failure notification cannot replace a newer authoritative state.
    b=snapshot('b',{plan:'pro',status:'past_due',updated:now+1});
    assert.equal((await sandbox.processSandboxWebhook(await event('evt_late','subscription.past_due','b'),env,provider)).status,200);
    assert.equal((await status('b')).effective_plan,'pro');

    a=snapshot('a',{status:'canceled',updated:now+3});
    b=snapshot('b',{plan:'pro',updated:now+2,scheduled:{action:'cancel'}});
    assert.equal((await sandbox.reconcileSandboxSubscriptions(env,provider,now+2*hour+2)).succeeded,2);
    assert.equal((await status('a')).effective_plan,'free');
    assert.equal((await status('b')).effective_plan,'pro');
    // Newer cancellation scheduling is authoritative, not inferred from event type.
    b=snapshot('b',{plan:'pro',updated:now+4,scheduled:{action:'cancel'}});
    assert.equal((await sandbox.processSandboxWebhook(await event('evt_cancel_scheduled','subscription.updated','b'),env,provider)).status,200);
    assert.equal((await status('b')).cancel_at_period_end,true);
    calls=[];
    assert.equal((await sandbox.reconcileSandboxSubscriptions(env,provider,now+3*hour+3)).checked,1);
    assert.deepEqual(calls,['/subscriptions/sub_b']);
    assert.equal((await sandbox.reconcileSandboxSubscriptions({...env,PADDLE_SANDBOX_API_KEY:'pdl_live_apikey_fixture'},async()=>assert.fail('not sandbox'),now+4*hour)).checked,0);
    for(const table of ['orna_subscriptions','orna_trials','orna_payment_identities','orna_payment_receipts']){
      assert.equal((await db.prepare('SELECT count(*) AS n FROM '+table).first()).n,0);
    }
  }finally{await mf.dispose();}
});

test('scheduled reconciliation caps each batch and eventually reaches remaining accounts',async()=>{
  const {mf,db,env}=await setup();
  try{
    // Two active accounts plus 13 more. Canceled and unbound rows stay out.
    for(let i=0;i<13;i++){
      const user='fixture_'+String(i).padStart(2,'0');
      await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',now,now).run();
      await db.prepare("INSERT INTO orna_paddle_sandbox_checkout(user_id,attempt_id,requested_plan,transaction_id,customer_id,subscription_id,plan,status,period_start_at,period_end_at,provider_updated_at,created_at) VALUES (?,?,?,?,?,?,'plus','active',?,?,?,?)")
        .bind(user,'attempt_'+user,'plus','txn_'+user,'ctm_'+user,'sub_'+user,now-day,now+day,now-2000,now-30*day).run();
    }
    const calls=[];
    const provider=async(url,options)=>{
      assert.equal(options.method,'GET');
      const user=new URL(url).pathname.split('/').pop().slice(4);
      calls.push(user);
      return Response.json({data:snapshot(user,{start:now-day,end:now+day})});
    };
    assert.deepEqual(await sandbox.reconcileSandboxSubscriptions(env,provider,now),{checked:12,succeeded:12,failed:0});
    assert.deepEqual(await sandbox.reconcileSandboxSubscriptions(env,provider,now+hour),{checked:12,succeeded:12,failed:0});
    assert.equal(new Set(calls).size,15,'oldest due accounts must not starve');
    assert.ok(!calls.includes('c')&&!calls.includes('d'));
  }finally{await mf.dispose();}
});

test('Worker hourly handler invokes Sandbox reconciliation independently of storage cleanup and the commercial gate',async t=>{
  const {mf,db,env}=await setup();
  const {default:worker}=await import('../src/index.mjs');
  const calls=[];
  const oldFetch=globalThis.fetch;
  const oldLog=console.log;
  const logs=[];
  const tasks=[];
  try{
    globalThis.fetch=async(input,options)=>{
      const url=new URL(input instanceof Request?input.url:String(input));
      if(url.origin!=='https://sandbox-api.paddle.com')return oldFetch(input,options);
      assert.equal(options.method,'GET');
      assert.equal(options.headers.Authorization,'Bearer '+config.PADDLE_SANDBOX_API_KEY);
      const user=url.pathname.split('/').pop().slice(4);
      calls.push(user);
      return Response.json({data:snapshot(user)});
    };
    console.log=(...args)=>logs.push(args);
    await worker.scheduled({cron:'0 * * * *',scheduledTime:now},{...env,ORNA_COMMERCIALIZATION_ENABLED:'false'},{waitUntil(task){tasks.push(task);}});
    await Promise.all(tasks);
    assert.deepEqual(calls.sort(),['a','b']);
    assert.deepEqual(logs,[['sandbox_subscription_reconciliation',{checked:2,succeeded:2,failed:0}]]);
    assert.equal((await sandbox.sandboxStatus(env,'a')).checkout.effective_plan,'plus');
    assert.equal((await db.prepare('SELECT count(*) AS n FROM orna_subscriptions').first()).n,0);
    calls.length=0;tasks.length=0;logs.length=0;
    await worker.scheduled({cron:'0 * * * *'},{...env,PADDLE_SANDBOX_API_KEY:undefined},{waitUntil(task){tasks.push(task);}});
    await Promise.all(tasks);
    assert.deepEqual(calls,[]);
    assert.deepEqual(logs,[]);
  }finally{globalThis.fetch=oldFetch;console.log=oldLog;await mf.dispose();}
});
