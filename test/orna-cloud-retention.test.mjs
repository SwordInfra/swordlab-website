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
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0035_orna_retention_deadline.sql','0025_orna_admin_grants.sql']){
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
    assert.equal((await row('paid')).records_delete_at,null);
    await apply('cancel-at-end',{cancel_at_period_end:1});
    assert.equal((await row('paid')).records_delete_at,null);
    await apply('payment-failed-with-period-remaining',{status:'past_due'});
    assert.equal((await row('paid')).records_delete_at,null,'do not schedule deletion while the paid period may still be valid');
    await reconcileCloudRetention(db,now+1000);
    assert.equal((await row('paid')).records_delete_at,null);
    await apply('payment-recovered');
    assert.equal((await row('paid')).records_delete_at,null);
    const before=Date.now();await apply('effective-loss',{status:'canceled'});
    const lost=(await row('paid')).records_delete_at-CLOUD_RETENTION_MS;
    assert.ok(lost>=before&&lost<=Date.now());
    await apply('duplicate-free-state',{status:'canceled'});
    assert.equal((await row('paid')).records_delete_at,lost+CLOUD_RETENTION_MS);
    await apply('restored',{plan:'plus'});
    assert.equal((await row('paid')).records_delete_at,null);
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
    assert.equal((await row('paid')).records_delete_at,now+DAY+CLOUD_RETENTION_MS);
    assert.equal((await row('overlap')).records_delete_at,null);
    const deadline=retentionDeadline(await row('paid'));
    assert.equal(deadline,now+61*DAY);
    assert.equal((await cloudAccess(db,'paid',now+DAY-1)).allowed,true);
    assert.equal((await cloudAccess(db,'paid',now+DAY)).allowed,false);
    assert.equal((await cloudAccess(db,'paid',deadline-1)).state,'retained');
    assert.equal((await cloudAccess(db,'paid',deadline)).state,'retained');
    // A grant restored before the deadline restores access and starts a
    // fresh retention window at its next expiry.
    await db.prepare("UPDATE orna_subscriptions SET period_start_at=?,period_end_at=?,updated_at=? WHERE user_id='paid'").bind(deadline-2*DAY,deadline+DAY,deadline-2*DAY).run();
    await retentionStatement(db,'paid',deadline-2*DAY).run();
    assert.equal((await cloudAccess(db,'paid',deadline-1)).allowed,true);
    assert.equal(retentionDeadline(await row('paid')),null);

    await reconcileCloudRetention(db,now+3*DAY);
    assert.equal((await row('existing')).records_delete_at,now+2*DAY+CLOUD_RETENTION_MS);
    // A delayed cron records the actual end of the grant, not the scan time.
    await reconcileCloudRetention(db,now+8*DAY);
    for(const id of ['trial','overlap']){
      assert.equal((await row(id)).records_delete_at,now+7*DAY+CLOUD_RETENTION_MS);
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
    // The deadline schedules deletion; it is not a permanent access lock.
    const expiredAt=deadline+61*DAY;
    assert.equal((await cloudAccess(db,'paid',expiredAt)).state,'retained');
    await reconcileCloudRetention(db,expiredAt);
    assert.equal((await row('paid')).records_delete_at,expiredAt);
    await db.prepare("UPDATE orna_subscriptions SET period_start_at=?,period_end_at=?,updated_at=? WHERE user_id='paid'").bind(expiredAt,expiredAt+DAY,expiredAt).run();
    await retentionStatement(db,'paid',expiredAt).run();
    assert.equal((await cloudAccess(db,'paid',expiredAt)).state,'eligible','late renewal restores remaining data');
    assert.equal((await row('paid')).records_delete_at,null);
    await db.prepare("UPDATE orna_cloud_retention SET records_delete_at=? WHERE user_id='paid'").bind(expiredAt).run();
    assert.equal((await cloudAccess(db,'paid',expiredAt)).allowed,true,'stale deletion date never denies active grant');
    const gate=cloudAccessCondition('paid',expiredAt,true);
    assert.equal((await db.prepare('SELECT ('+gate.sql+') AS allowed').bind(...gate.args).first()).allowed,1);
    await reconcileCloudRetention(db,expiredAt);
    assert.equal((await row('paid')).records_delete_at,null,'reconciliation repairs failed deadline clearing');

    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM user').first()).n,6);
    await db.prepare("DELETE FROM user WHERE id='trial'").run();
    assert.equal(await row('trial'),null);

  }finally{await mf.dispose();}
});


test('first trial restores access at any deadline, even without cron',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'trial-retention'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),start=Date.now()-100*DAY,end=start+DAY,deadline=end+CLOUD_RETENTION_MS;
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0035_orna_retention_deadline.sql','0025_orna_admin_grants.sql']){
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
      assert.equal((await row(id)).records_delete_at,null,'no expiry scan has run');
      assert.deepEqual(await cloudAccess(db,id,end-1),{allowed:true,state:'eligible',until:end});
      assert.equal((await cloudAccess(db,id,end)).state,'retained');
      assert.equal((await cloudAccess(db,id,deadline+offset)).state,'retained');
      const trial=await activateTrial(db,id,deadline+offset);
      assert.equal(trial.effective_plan,'pro','new trial entitlement is still valid');
      assert.equal((await row(id)).records_delete_at,null);
      assert.equal((await cloudAccess(db,id,deadline+offset)).allowed,true);
      assert.equal(await sqlAllowed(id,deadline+offset),true);
      await activateTrial(db,id,deadline+offset+1);
      assert.equal((await row(id)).records_delete_at,null,'retry leaves deletion unscheduled');
    }
  }finally{await mf.dispose();}
});

test('additive deadline migration preserves historical loss and wire compatibility without archiving or deleting records',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'retention-migration'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),now=Date.now(),lost=now-61*DAY;
    async function migrate(file){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0021_orna_cloud_retention.sql','0025_orna_admin_grants.sql','0034_orna_cloud_datasets.sql'])await migrate(file);
    for(const id of ['active','lost'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(id,id,id+'@example.test',lost,lost).run();
    await db.prepare("INSERT INTO orna_cloud_retention(user_id,eligible_until,checked_at,dataset_epoch) VALUES ('active',?,?,'legacy-token')").bind(now+DAY,now).run();
    await db.prepare("INSERT INTO orna_cloud_retention(user_id,lost_at,expired_at,checked_at,dataset_epoch) VALUES ('lost',?,?,?,'old-token')").bind(lost,lost+CLOUD_RETENTION_MS,now).run();
    await db.prepare("INSERT INTO orna_expired_cloud_datasets VALUES ('lost','old-token',NULL,?,?,12)").bind(lost,now).run();
    await db.prepare("INSERT INTO orna_subscriptions VALUES ('active','pro','active',?,?,0,?)").bind(now-1000,now+DAY,now).run();
    await migrate('0035_orna_retention_deadline.sql');
    const row=id=>db.prepare('SELECT * FROM orna_cloud_retention WHERE user_id=?').bind(id).first();
    assert.equal((await row('active')).records_delete_at,null);
    assert.equal((await row('lost')).records_delete_at,lost+CLOUD_RETENTION_MS);
    assert.equal((await cloudAccess(db,'active',now)).dataset_epoch,'legacy-token');
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_expired_cloud_datasets").first()).n,1);
    await setAccountGrant(db,'lost',{plan:'pro',ends_at:now+DAY},'fixture',now);
    assert.equal((await row('lost')).records_delete_at,null);
    assert.equal((await cloudAccess(db,'lost',now)).allowed,true);
    assert.equal((await cloudAccess(db,'lost',now)).dataset_epoch,'old-token');
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_expired_cloud_datasets").first()).n,1);
  }finally{await mf.dispose();}
});
