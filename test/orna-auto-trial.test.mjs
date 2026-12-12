import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {getEntitlements,TRIAL_DURATION_MS} from '../src/products/orna/billing.mjs';
import {cloudAccess,cloudAccessCondition} from '../src/products/orna/cloud-retention.mjs';

test('new verified registrations get one automatic trial; preexisting and subscribed accounts do not',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'auto-trial'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB');
    const migrate=async file=>{
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    };
    for(const file of ['0001_auth.sql','0013_orna_billing.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0025_orna_admin_grants.sql'])await migrate(file);
    const add=async(id,verified=0)=>db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').bind(id,id,id+'@example.test',verified,new Date().toISOString(),new Date().toISOString()).run();
    const verify=id=>db.prepare('UPDATE user SET emailVerified=1 WHERE id=?').bind(id).run();
    const trial=id=>db.prepare('SELECT * FROM orna_trials WHERE user_id=?').bind(id).first();
    await add('old');await add('old-verified',1);
    await migrate('0031_orna_automatic_trial.sql');
    await migrate('0035_orna_retention_deadline.sql');
    await migrate('0036_orna_trial_retention_deadline.sql');
    await migrate('0037_orna_disable_retention_scheduling.sql');
    await add('new');await add('paid');
    assert.equal(await trial('new'),null);
    await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES ('paid','plus','active',?,?,0,?)").bind(Date.now()-1000,Date.now()+3600000,Date.now()).run();
    await verify('old');await verify('paid');await verify('new');
    for(const id of ['old','old-verified','paid'])assert.equal(await trial(id),null);
    const first=await trial('new');
    assert.ok(first.started_at<=Date.now()&&first.started_at>Date.now()-10000);
    assert.equal(first.ends_at-first.started_at,TRIAL_DURATION_MS);
    assert.equal((await getEntitlements(db,'new')).effective_plan,'pro');
    assert.equal((await cloudAccess(db,'new',first.ends_at-1)).state,'eligible');
    assert.deepEqual(await cloudAccess(db,'new',first.ends_at),{allowed:false,state:'retained'});
    assert.equal(await db.prepare("SELECT * FROM orna_cloud_retention WHERE user_id='new'").first(),null);
    // New registrations may have received a complimentary grant before verification.
    // Remaining data is accessible when a valid trial starts.
    for(const [id,age] of [['retained',30],['expired',61]]){
      await add(id);
      const ended=Date.now()-age*86400000;
      await db.prepare('INSERT INTO orna_cloud_retention(user_id,eligible_until,records_delete_at,checked_at) VALUES (?,?,NULL,?)').bind(id,ended,ended-1000).run();
      await verify(id);
      const started=(await trial(id)).started_at;
      const journal=await db.prepare('SELECT * FROM orna_cloud_retention WHERE user_id=?').bind(id).first();
      assert.equal(journal.records_delete_at,null);
      assert.equal(journal.eligible_until,ended);
      assert.equal((await getEntitlements(db,id)).effective_plan,'pro');
      assert.equal((await cloudAccess(db,id,started)).allowed,true);
      const gate=cloudAccessCondition(id,started,true);
      assert.equal(Boolean((await db.prepare('SELECT ('+gate.sql+') AS allowed').bind(...gate.args).first()).allowed),true);
    }
    await verify('new');
    await db.prepare("UPDATE user SET emailVerified=0 WHERE id='new'").run();
    await verify('new');
    assert.deepEqual(await trial('new'),first);
  }finally{await mf.dispose();}
});
