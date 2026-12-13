import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {bindPaymentIdentity,reconcilePaymentEvent} from '../src/products/orna/payment-reconciliation.mjs';
import {getEntitlements,getTrialStatus} from '../src/products/orna/billing.mjs';
import worker from '../src/index.mjs';

test('verified provider snapshots reconcile atomically and preserve trial history',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'payment'},compatibilityDate:'2026-10-26'}));
  try {
    const db=await mf.getD1Database('AUTH_DB'),now=Date.now();
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0035_orna_retention_deadline.sql','0025_orna_admin_grants.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const id of ['a','b'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(id,id,id+'@example.test',now,now).run();
    const identity=(id)=>({provider:'test',customer_id:'cus_'+id,subscription_id:'sub_'+id});
    const event=(id,e)=>({...identity(id),event_id:e});
    const snapshot=(id,overrides={})=>({...identity(id),plan:'plus',status:'active',period_start_at:now-1000,period_end_at:now+86400000,cancel_at_period_end:0,...overrides});
    const apply=(id,e,overrides)=>reconcilePaymentEvent(db,event(id,e),async()=>snapshot(id,overrides));
    const plan=async id=>(await getEntitlements(db,id)).effective_plan;
    assert.equal(await bindPaymentIdentity(db,'a',identity('a')),true);
    assert.equal(await bindPaymentIdentity(db,'a',identity('a')),true);
    assert.equal(await bindPaymentIdentity(db,'b',identity('a')),false);
    assert.equal(await bindPaymentIdentity(db,'a',identity('b')),false);
    assert.equal(await bindPaymentIdentity(db,'b',identity('b')),true);
    assert.equal(await plan('a'),'free'); // identity is not proof of payment
    assert.equal(await reconcilePaymentEvent(db,event('missing','unknown'),async()=>assert.fail('unknown customer fetched')),'unmapped');
    assert.equal(await apply('a','evt_1'),'applied');
    assert.equal(await plan('a'),'plus');
    assert.equal(await plan('b'),'free');
    assert.equal(await reconcilePaymentEvent(db,event('a','evt_1'),async()=>assert.fail('replayed event fetched')),'duplicate');
    await assert.rejects(reconcilePaymentEvent(db,event('a','wrong_snapshot'),async()=>snapshot('b')),/identity/);
    await assert.rejects(apply('a','bad_plan',{plan:'free'}),/invalid_subscription/);
    assert.equal(await plan('a'),'plus');
    assert.equal(await apply('a','evt_2',{plan:'pro'}),'applied');
    assert.equal(await plan('a'),'pro');
    const renewalEnd=now+31*86400000;
    assert.equal(await apply('a','renewal',{plan:'pro',period_start_at:now,period_end_at:renewalEnd}),'applied');
    assert.equal((await getEntitlements(db,'a')).subscription.period_end_at,renewalEnd);
    assert.equal(await apply('a','downgrade',{plan:'plus'}),'applied');
    assert.equal(await plan('a'),'plus');
    assert.equal(await apply('a','evt_3',{plan:'pro',status:'past_due'}),'applied');
    assert.equal(await plan('a'),'free');
    assert.equal(await apply('a','evt_4',{plan:'pro'}),'applied');
    assert.equal(await plan('a'),'pro');
    assert.equal(await apply('a','evt_5',{plan:'pro',cancel_at_period_end:1}),'applied');
    assert.equal((await getEntitlements(db,'a')).subscription.cancel_at_period_end,true);
    assert.equal(await apply('a','evt_6',{plan:'pro',period_end_at:now}),'applied');
    assert.equal(await plan('a'),'free');
    assert.equal((await getTrialStatus(db,'a')).reason,'subscription_exists');
    // A delayed older notification must trigger a fresh provider read, never
    // apply the event body. Concurrent fetches may finish out of order.
    let release,entered;
    const started=new Promise(r=>entered=r),blocked=new Promise(r=>release=r);
    const slow=reconcilePaymentEvent(db,event('a','slow'),async()=>{entered();await blocked;return snapshot('a',{plan:'pro'});});
    await started;
    assert.equal(await apply('a','newer',{status:'canceled'}),'applied');
    release();
    assert.equal(await slow,'superseded');
    assert.equal(await plan('a'),'free');
    assert.equal(await apply('a','slow',{status:'canceled'}),'applied');
    assert.equal(await plan('a'),'free');
    await assert.rejects(reconcilePaymentEvent(db,event('b','retry'),async()=>{throw Error('provider unavailable');}),/provider unavailable/);
    assert.equal(await apply('b','retry',{plan:'pro'}),'applied');
    assert.equal(await plan('b'),'pro');
    // A receipt write failure must roll back the subscription update.
    await db.prepare("CREATE TRIGGER reject_test_receipt BEFORE INSERT ON orna_payment_receipts WHEN NEW.event_id='rollback' BEGIN SELECT RAISE(ABORT,'receipt failure'); END").run();
    await assert.rejects(apply('b','rollback',{status:'canceled'}),/receipt failure/);
    assert.equal(await plan('b'),'pro');
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_payment_receipts WHERE event_id='rollback'").first()).n,0);
    await db.prepare('DROP TRIGGER reject_test_receipt').run();
    assert.equal(await apply('b','rollback',{status:'canceled'}),'applied');
    assert.equal(await plan('b'),'free');
    assert.equal(await reconcilePaymentEvent(db,event('a','retry'),async()=>assert.fail('duplicate provider event fetched')),'duplicate');
    assert.equal(await plan('a'),'free');
    // Pause purchases, not billing or reconciliation. The checkout gate
    // precedes account configuration; unknown routes still pass through the
    // ordinary account and extension authentication boundaries.
    const env={ASSETS:{fetch(){assert.fail('must not serve');}},AUTH_DB:db,
      BETTER_AUTH_SECRET:'fixture-only-secret-at-least-32-bytes',ORNA_CHECKOUT_ENABLED:'false'};
    const post=(path,config=env)=>worker.fetch(new Request('https://swordlab.dev'+path,{method:'POST'}),config,{});
    const checkout=await post('/api/products/orna/billing/v1/checkout',{ORNA_CHECKOUT_ENABLED:'false'});
    assert.equal(checkout.status,404);
    assert.equal((await checkout.json()).error,'not_found');
    const unknownWebhook=await post('/api/products/orna/billing/v1/webhook');
    assert.equal(unknownWebhook.status,404);
    assert.equal((await unknownWebhook.json()).error,'not_found');
    const unauthenticated=await post('/api/orna/v1/billing/manage');
    assert.equal(unauthenticated.status,401);
    assert.equal((await unauthenticated.json()).error,'sign_in_required');
    const discovery=await worker.fetch(new Request('https://swordlab.dev/api/products/orna/billing/v1/config'),env,{});
    assert.equal(discovery.status,200);
    assert.deepEqual(await discovery.json(),{enabled:true});
    await db.prepare('DELETE FROM user WHERE id=?').bind('b').run();
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_payment_identities WHERE user_id=?').bind('b').first()).n,0);
  } finally {await mf.dispose();}
});
