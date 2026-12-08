import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {digest} from '../src/shared/auth/extension.mjs';
import worker from '../src/index.mjs';
import {getTrialStatus,TRIAL_DURATION_MS} from '../src/products/orna/billing.mjs';

import {activateTrial} from './orna-trial-fixture.mjs';

const now=1_800_000_000_000;
const plugin='/api/orna/v1/billing/trial',web='/api/products/orna/billing/v1/trial';
const origin='https://swordlab.dev';

test('legacy trial endpoints never activate trials and preserve existing trial and paid state',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'trial'},compatibilityDate:'2026-10-26'}));
  try {
    const db=await mf.getD1Database('AUTH_DB');
    for(const file of ['0001_auth.sql','0002_extension.sql','0012_orna_device_sessions.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0035_orna_retention_deadline.sql','0023_orna_paddle_live_management.sql','0025_orna_admin_grants.sql','0029_orna_online_leases.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),BETTER_AUTH_SECRET:'s'.repeat(48)};
    const expires=new Date(Date.now()+3600000).toISOString();
    for(const [id,verified] of [['a',1],['b',1],['c',1],['d',0],['e',1],['f',1],['g',1]]){
      // Preexisting accounts cannot claim a new trial.
      const created=new Date(id==='a'?now-365*86400000:Date.now()).toISOString();
      await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').bind(id,id,id+'@example.test',verified,created,created).run();
      await db.prepare('INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(id,expires,id,created,created,id).run();
      await seedDevice(db,id.repeat(43),env.ORNA_CRX_EXTENSION_ID,id,Date.now()+3600000);
    }
    const row=id=>db.prepare('SELECT * FROM orna_trials WHERE user_id=?').bind(id).first();
    const sub=async(id,status,start,end)=>db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'plus',?,?,?,?,?)").bind(id,status,start,end,0,now).run();
    const request=(path,user='a',method='GET',body,headers={},host=origin)=>worker.fetch(new Request(host+path,{method,headers:{...(user?{authorization:'Bearer '+user.repeat(43)}:{}),...(body!==undefined?{'content-type':'application/json'}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})}),env,{});
    const status=await getTrialStatus(db,'a',now);
    assert.equal(status.eligible,false);
    assert.equal(status.trial.status,'not_started');
    assert.equal(await row('a'),null);
    assert.equal((await request(plugin)).status,404);
    assert.equal((await request(plugin,'a','POST',{confirm:true})).status,404);
    assert.equal(await row('a'),null);
    env.ORNA_COMMERCIALIZATION_ENABLED='true';
    assert.equal((await request(plugin,null)).status,401);
    assert.equal((await request(plugin,'d')).status,401);
    assert.equal((await request(web,'a')).status,401);
    assert.equal((await request(web,'a','POST',{confirm:true},{origin:'https://evil.test'})).status,403);
    assert.equal((await request(plugin,'a','GET',undefined,{},'https://evil.test')).status,403);
    assert.equal((await request(plugin,'a','DELETE')).status,405);
    for(const body of [{},{confirm:false},{confirm:true,user_id:'b'},{confirm:true,started_at:now}]){
      assert.equal((await request(plugin,'a','POST',body)).status,400);
    }
    assert.equal(await row('a'),null);
    const [first,second]=await Promise.all([request(plugin+'?user_id=b','a','POST',{confirm:true}),request(plugin,'a','POST',{confirm:true})]);
    assert.equal(first.status,409);
    assert.equal(second.status,409);
    assert.equal((await first.json()).reason,'automatic_trial_only');
    assert.equal(await row('a'),null);
    assert.equal(await row('b'),null);
    assert.equal((await request(plugin,'b')).status,200);
    assert.equal(await row('b'),null);
    // Existing active trials stay unchanged even when an old client posts.
    await activateTrial(db,'a',Date.now());
    const before=await row('a');
    const replay=await request(plugin,'a','POST',{confirm:true});
    assert.equal(replay.status,200);
    assert.equal((await replay.json()).effective_plan,'pro');
    assert.deepEqual(await row('a'),before);
    const exact=await activateTrial(db,'b',now);
    assert.equal(exact.trial.started_at,now);
    assert.equal((await getTrialStatus(db,'b',now+TRIAL_DURATION_MS-1)).effective_plan,'pro');
    const ended=await getTrialStatus(db,'b',now+TRIAL_DURATION_MS);
    assert.equal(ended.effective_plan,'free');
    assert.equal(ended.trial.status,'expired');
    assert.equal(ended.eligible,false);
    const retry=await activateTrial(db,'b',now+TRIAL_DURATION_MS);
    assert.equal(retry.trial.started_at,now);
    assert.equal(retry.effective_plan,'free');
    await sub('c','active',now-1000,now+1000);
    assert.equal((await getTrialStatus(db,'c',now)).reason,'subscription_exists');
    assert.equal((await activateTrial(db,'c',now)).effective_plan,'plus');
    assert.equal(await row('c'),null);
    // The HTTP mutation also rejects a subscription snapshot, even after expiry.
    const denied=await request(plugin,'c','POST',{confirm:true});
    assert.equal(denied.status,409);
    assert.equal((await denied.json()).reason,'subscription_exists');
    assert.equal(await row('c'),null);
    await sub('e','canceled',now-2000,now-1000);
    assert.equal((await activateTrial(db,'e',now)).reason,'subscription_exists');
    assert.equal(await row('e'),null);
    await sub('f','pending',now-1000,now+1000);
    assert.equal((await activateTrial(db,'f',now)).reason,'subscription_exists');
    assert.equal(await row('f'),null);
    await activateTrial(db,'g',now);
    await sub('g','active',now-1000,now+1000);
    assert.equal((await getTrialStatus(db,'g',now)).effective_plan,'plus');
    assert.equal((await activateTrial(db,'g',now)).trial.started_at,now);
    assert.equal((await activateTrial(db,'d',now)).reason,'account_ineligible');
    assert.equal(await row('d'),null);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_subscriptions').first()).n,4);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_trials').first()).n,3);
    env.ORNA_COMMERCIALIZATION_ENABLED='false';
    assert.equal((await request(plugin,'b','POST',{confirm:true})).status,404);
  }finally{await mf.dispose();}
});
