import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {bindPaymentIdentity,reconcilePaymentEvent} from '../src/products/orna/payment-reconciliation.mjs';
import {activateTrial} from './orna-trial-fixture.mjs';
import {setAccountGrant} from '../src/products/orna/billing.mjs';
import {cloudAccess,cloudAccessCondition} from '../src/products/orna/cloud-retention.mjs';
import worker from '../src/index.mjs';
import {validSettings,validVersionedSettings} from '../src/products/orna/settings.mjs';

const DAY=86400000;
async function migrate(db,file){
  const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
}
async function fixture(fn){
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'retention'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),now=Date.now();
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0035_orna_retention_deadline.sql','0025_orna_admin_grants.sql'])await migrate(db,file);
    for(const id of ['paid','trial','legacy','overlap','grant','unused'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(id,id,id+'@example.test',now,now).run();
    await fn(db,now);
  }finally{await mf.dispose();}
}
const row=(db,id)=>db.prepare('SELECT * FROM orna_cloud_retention WHERE user_id=?').bind(id).first();
async function gate(db,id,now){
  const condition=cloudAccessCondition(id,now,true);
  return Boolean((await db.prepare('SELECT ('+condition.sql+') AS allowed').bind(...condition.args).first()).allowed);
}
test('entitlement changes never create a deletion schedule; access is restored after any lapse',()=>fixture(async(db,now)=>{
  const link={provider:'test',customer_id:'cus_paid',subscription_id:'sub_paid'};
  assert.equal(await bindPaymentIdentity(db,'paid',link),true);
  const apply=(event_id,overrides={})=>reconcilePaymentEvent(db,{...link,event_id},async()=>({...link,plan:'pro',status:'active',period_start_at:now-1000,period_end_at:now+DAY,cancel_at_period_end:0,...overrides}));
  for(const [id,overrides,allowed] of [['start',{},true],['cancel-at-end',{cancel_at_period_end:1},true],['failed',{status:'past_due'},false],['canceled',{status:'canceled'},false],['renewed',{plan:'plus'},true]]){
    await apply(id,overrides);
    assert.equal(await row(db,'paid'),null,'billing must not write retention journal');
    assert.equal((await cloudAccess(db,'paid',now)).allowed,allowed);
    assert.equal(await gate(db,'paid',now),allowed);
  }
  for(const id of ['trial','overlap'])await activateTrial(db,id,now);
  await db.prepare("INSERT INTO orna_subscriptions VALUES ('overlap','plus','active',?,?,0,?)").bind(now,now+DAY,now).run();
  await setAccountGrant(db,'grant',{plan:'pro',ends_at:now+DAY},'fixture',now);
  await setAccountGrant(db,'grant',{plan:'free',ends_at:null},'fixture',now+1000);
  assert.equal((await cloudAccess(db,'overlap',now+2*DAY)).allowed,true);
  for(const at of [now+8*DAY,now+61*DAY,now+365*DAY]){
    for(const id of ['paid','trial','overlap','grant','unused']){
      const access=await cloudAccess(db,id,at);
      assert.equal(access.allowed,false);
      assert.equal(Object.hasOwn(access,'deadline'),false);
      assert.equal(await gate(db,id,at),false);
      assert.equal(await row(db,id),null);
    }
  }
  await setAccountGrant(db,'trial',{plan:'pro',ends_at:now+366*DAY},'fixture',now+365*DAY);
  assert.equal((await cloudAccess(db,'trial',now+365*DAY)).allowed,true);
  assert.equal(await gate(db,'trial',now+365*DAY),true);
  assert.equal(await row(db,'trial'),null);
}));
test('legacy deadline and epoch remain untouched; no scheduled retention mutation or new archive',()=>fixture(async(db,now)=>{
  const lost=now-365*DAY;
  await db.prepare("INSERT INTO orna_cloud_retention(user_id,lost_at,expired_at,checked_at,records_delete_at,dataset_epoch) VALUES ('legacy',?,?,?,?, 'old-token')").bind(lost,lost+60*DAY,lost,lost+60*DAY).run();
  await db.prepare("INSERT INTO orna_expired_cloud_datasets VALUES ('legacy','old-token',NULL,?,?,12)").bind(lost,now).run();
  const before=await row(db,'legacy');
  assert.equal((await cloudAccess(db,'legacy',now)).allowed,false);
  assert.equal(Object.hasOwn(await cloudAccess(db,'legacy',now),'deadline'),false);
  await setAccountGrant(db,'legacy',{plan:'pro',ends_at:now+DAY},'fixture',now);
  assert.equal((await cloudAccess(db,'legacy',now)).dataset_epoch,undefined);
  assert.equal(await gate(db,'legacy',now),true);
  const tasks=[];
  await worker.scheduled({scheduledTime:now},{AUTH_DB:db,ORNA_CLOUD_ENTITLEMENTS_ENABLED:'true'},{waitUntil(task){tasks.push(task);}});
  await Promise.all(tasks);
  assert.deepEqual(await row(db,'legacy'),before);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_expired_cloud_datasets").first()).n,1);
}));

test('entitlement gates do not depend on retired retention schema',()=>fixture(async(db,now)=>{
  for(const table of ['orna_expired_cloud_rows','orna_expired_cloud_datasets','orna_cloud_retention'])
    await db.prepare('DROP TABLE '+table).run();
  assert.equal((await cloudAccess(db,'trial',now)).allowed,false);
  await activateTrial(db,'trial',now);
  assert.equal((await cloudAccess(db,'trial',now)).allowed,true);
  assert.equal(await gate(db,'trial',now),true);
  assert.equal(await gate(db,'trial',now+365*DAY),false);
}));

test('retired fresh-library option is no longer part of the settings contract',()=>{
  const input={sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:true,expected_updated_at:null};
  assert.equal(validSettings(input),true);
  assert.equal(validVersionedSettings(input),true);
  assert.equal(validSettings({...input,confirm_fresh_library:true}),false);
  assert.equal(validVersionedSettings({...input,confirm_fresh_library:true}),false);
});
