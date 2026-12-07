import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {bindPaymentIdentity,reconcilePaymentEvent} from '../src/products/orna/payment-reconciliation.mjs';
import {activateTrial} from './orna-trial-fixture.mjs';
import {setAccountGrant} from '../src/products/orna/billing.mjs';
import {retentionStatement,reconcileCloudRetention,retentionDeadline,CLOUD_RETENTION_MS,cloudAccess,cloudAccessCondition} from '../src/products/orna/cloud-retention.mjs';

const DAY=86400000;
test('production entitlement transitions track retention atomically; never-entitled accounts are not expired',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'retention'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),now=Date.now();
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0025_orna_admin_grants.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const id of ['paid','trial','legacy','overlap','existing','historical'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(id,id,id+'@example.test',now,now).run();
    const row=id=>db.prepare('SELECT * FROM orna_cloud_retention WHERE user_id=?').bind(id).first();
    const link={provider:'test',customer_id:'cus_paid',subscription_id:'sub_paid'};
    assert.equal(await bindPaymentIdentity(db,'paid',link),true);
    const apply=(event_id,overrides={})=>reconcilePaymentEvent(db,{...link,event_id},async()=>({...link,plan:'pro',status:'active',period_start_at:now-1000,period_end_at:now+DAY,cancel_at_period_end:0,...overrides}));
    await apply('paid-start');
    assert.equal((await row('paid'))?.eligible_until,now+DAY);
    assert.equal((await row('paid')).lost_at,null);
    await apply('cancel-at-end',{cancel_at_period_end:1});
    assert.equal((await row('paid')).lost_at,null);
    const before=Date.now();await apply('effective-loss',{status:'canceled'});
    const lost=(await row('paid')).lost_at;
    assert.ok(lost>=before&&lost<=Date.now());
    await apply('duplicate-free-state',{status:'canceled'});
    assert.equal((await row('paid')).lost_at,lost);
    await apply('restored',{plan:'plus'});
    assert.equal((await row('paid')).lost_at,null);
    assert.equal((await row('paid')).eligible_until,now+DAY);
    await activateTrial(db,'trial',now);
    assert.equal((await row('trial'))?.eligible_until,now+7*DAY);
    assert.equal(await row('legacy'),null);
    assert.deepEqual(await cloudAccess(db,'legacy',now),{allowed:false,state:'unentitled'});
    assert.equal(retentionDeadline(await row('paid')),null);
    assert.equal(CLOUD_RETENTION_MS,60*DAY);
    const sub=(id,start,end)=>db.prepare("INSERT INTO orna_subscriptions VALUES (?,'plus','active',?,?,0,?)").bind(id,start,end,now).run();
    await sub('existing',now-1000,now+2*DAY);
    await sub('historical',now-2*DAY,now-DAY);
    assert.equal(await row('existing'),null);
    await reconcileCloudRetention(db,now);
    assert.equal((await row('existing')).eligible_until,now+2*DAY);
    assert.equal(await row('historical'),null,'no retroactive deadline for pre-launch history');

    // The trial outlives the paid subscription. No loss at paid expiry.
    await activateTrial(db,'overlap',now);
    await sub('overlap',now,now+DAY);
    await retentionStatement(db,'overlap',now).run();
    assert.equal((await row('overlap')).eligible_until,now+7*DAY);
    await reconcileCloudRetention(db,now+DAY);
    assert.equal((await row('paid')).lost_at,now+DAY);
    assert.equal((await row('overlap')).lost_at,null);
    const deadline=retentionDeadline(await row('paid'));
    assert.equal(deadline,now+61*DAY);
    assert.equal((await cloudAccess(db,'paid',now+DAY-1)).allowed,true);
    assert.equal((await cloudAccess(db,'paid',now+DAY)).allowed,false);
    assert.equal((await cloudAccess(db,'paid',deadline-1)).state,'retained');
    assert.equal((await cloudAccess(db,'paid',deadline)).state,'expired');
    // A grant restored before the deadline restores access and starts a
    // fresh retention window at its next expiry.
    await db.prepare("UPDATE orna_subscriptions SET period_start_at=?,period_end_at=?,updated_at=? WHERE user_id='paid'").bind(deadline-2*DAY,deadline+DAY,deadline-2*DAY).run();
    await retentionStatement(db,'paid',deadline-2*DAY).run();
    assert.equal((await cloudAccess(db,'paid',deadline-1)).allowed,true);
    assert.equal(retentionDeadline(await row('paid')),null);

    await reconcileCloudRetention(db,now+3*DAY);
    assert.equal((await row('existing')).lost_at,now+2*DAY);
    // A delayed cron records the actual end of the grant, not the scan time.
    await reconcileCloudRetention(db,now+8*DAY);
    for(const id of ['trial','overlap']){
      assert.equal((await row(id)).lost_at,now+7*DAY);
      assert.equal(retentionDeadline(await row(id)),now+67*DAY);
    }
    await reconcileCloudRetention(db,deadline);
    assert.equal(await row('legacy'),null);
    assert.equal(await row('historical'),null);
    await reconcileCloudRetention(db,deadline+DAY+1000);
    assert.equal(retentionDeadline(await row('paid')),deadline+61*DAY);
    // Older scan timestamps cannot undo a newer grant observation.
    await retentionStatement(db,'paid',now+DAY).run();
    assert.equal(retentionDeadline(await row('paid')),deadline+61*DAY);
    // Expiry is a logical lock on the old dataset, not physical deletion.
    const expiredAt=deadline+61*DAY;
    assert.equal((await cloudAccess(db,'paid',expiredAt)).state,'expired');
    await reconcileCloudRetention(db,expiredAt);
    assert.equal((await row('paid')).expired_at,expiredAt);
    await db.prepare("UPDATE orna_subscriptions SET period_start_at=?,period_end_at=?,updated_at=? WHERE user_id='paid'").bind(expiredAt,expiredAt+DAY,expiredAt).run();
    await retentionStatement(db,'paid',expiredAt).run();
    assert.equal((await cloudAccess(db,'paid',expiredAt)).state,'expired','late renewal cannot expose logically expired data');

    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM user').first()).n,6);
    await db.prepare("DELETE FROM user WHERE id='trial'").run();
    assert.equal(await row('trial'),null);

  }finally{await mf.dispose();}
});


test('first trial after complimentary access expiry cannot reopen an expired dataset, even without cron',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'trial-retention'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),start=Date.now()-100*DAY,end=start+DAY,deadline=end+CLOUD_RETENTION_MS;
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0025_orna_admin_grants.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const row=id=>db.prepare('SELECT * FROM orna_cloud_retention WHERE user_id=?').bind(id).first();
    const sqlAllowed=async(id,now)=>{
      const gate=cloudAccessCondition(id,now,true);
      return Boolean((await db.prepare('SELECT ('+gate.sql+') AS allowed').bind(...gate.args).first()).allowed);
    };
    for(const [id,offset] of [['before',-1],['exact',0],['late',1]]){
      await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(id,id,id+'@example.test',start,start).run();
      assert.equal(await setAccountGrant(db,id,{plan:'plus',ends_at:end},'fixture',start),true);
      assert.equal((await row(id)).eligible_until,end);
      assert.equal((await row(id)).lost_at,null,'no expiry scan has run');
      assert.deepEqual(await cloudAccess(db,id,end-1),{allowed:true,state:'eligible',until:end});
      assert.equal((await cloudAccess(db,id,end)).state,'retained');
      assert.equal((await cloudAccess(db,id,deadline+offset)).state,offset<0?'retained':'expired');
      const trial=await activateTrial(db,id,deadline+offset);
      assert.equal(trial.effective_plan,'pro','new trial entitlement is still valid');
      assert.equal((await row(id)).expired_at,offset<0?null:deadline);
      assert.equal((await cloudAccess(db,id,deadline+offset)).allowed,offset<0);
      assert.equal(await sqlAllowed(id,deadline+offset),offset<0);
      await activateTrial(db,id,deadline+offset+1);
      assert.equal((await row(id)).expired_at,offset<0?null:deadline,'retry cannot reset expiration');
    }
  }finally{await mf.dispose();}
});
