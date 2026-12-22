import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest} from '../src/shared/auth/extension.mjs';

test('Orna progress: auth, isolation, CAS, retry, backward reading, validation and cascading deletion',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},compatibilityDate:'2026-10-26'}));
  try {
    const db=await mf.getD1Database('AUTH_DB');
    for(const file of ['0001_auth.sql','0002_extension.sql','0003_orna_progress.sql','0004_orna_settings.sql','0012_orna_device_sessions.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0017_orna_progress_operation_time.sql','0023_orna_paddle_live_management.sql','0025_orna_admin_grants.sql','0029_orna_online_leases.sql','0008_orna_pdf_objects.sql','0028_orna_pdf_upload_reservations.sql','0042_orna_cloud_reset.sql','0052_orna_account_reading_reset.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
    const now=Date.now(), expires=new Date(now+3600000).toISOString();
    for(const user of ['a','b']){
      await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
      await db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
      await seedDevice(db,user.repeat(43),'a'.repeat(32),user,now+3600000);
      await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'pro','active',?,?,0,?)").bind(user,now-1000,now+3600000,now).run();
    }
    const key='k'.repeat(43), device_id=crypto.randomUUID();
    const req=(op,body,user='a')=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/progress/'+op,{method:'POST',headers:{'content-type':'application/json',...(user?{authorization:'Bearer '+user.repeat(43)}:{})},body:JSON.stringify(body)}),env,{});
    const push=async(change,user='a')=>{const r=await req('push',{changes:[change]},user);assert.equal(r.status,200,await r.clone().text());return (await r.json()).results[0];};
    const change={key,page:100,base_revision:0,device_id,mutation_id:crypto.randomUUID()};
    assert.equal((await req('pull',{keys:[key]},null)).status,401);
    assert.equal((await req('pull',{keys:[key]})).status,409);
    assert.equal((await req('push',{changes:[change]})).status,409);
    await db.prepare("INSERT INTO orna_settings VALUES ('a','orna_cloud',?)").bind(now).run();
    assert.deepEqual((await (await req('pull',{keys:[key]})).json()).records,[]);
    const first=await push(change);assert.equal(first.status,'applied');assert.equal(first.record.revision,1);
    assert.deepEqual((await push(change)).record,first.record);
    const other={...change,page:25,mutation_id:crypto.randomUUID()};
    assert.equal((await push(other)).status,'conflict');
    const second=await push({...other,base_revision:1});assert.equal(second.record.page,25);assert.equal(second.record.revision,2);
    assert.equal((await push(change)).status,'conflict');
    // Operation time is independent of server arrival time, and the CAS
    // revision remains authoritative for competing writes.
    const opKey='o'.repeat(43);
    const op={...change,key:opKey,page:40,operation_at:now-60000,mutation_id:crypto.randomUUID()};
    const offline=await push(op);
    assert.equal(offline.status,'applied');
    assert.equal(offline.record.operation_at,op.operation_at);
    assert.ok(offline.record.updated_at>offline.record.operation_at);
    assert.deepEqual((await push(op)).record,offline.record);
    const pulled=await (await req('pull',{keys:[opKey]})).json();
    assert.equal(pulled.records[0].operation_at,op.operation_at);
    const backward={...op,page:5,base_revision:1,operation_at:now-30000,mutation_id:crypto.randomUUID()};
    assert.equal((await push(backward)).record.operation_at,backward.operation_at);
    const stale={...op,page:99,mutation_id:crypto.randomUUID()};
    assert.equal((await push(stale)).status,'conflict');
    const future={...backward,base_revision:2,operation_at:now+86400000,mutation_id:crypto.randomUUID()};
    // UTC milliseconds are preserved verbatim; no clock calibration.
    const futureResult=await push(future);
    assert.equal(futureResult.status,'applied');
    assert.equal(futureResult.record.operation_at,future.operation_at);
    const older=await push({...backward,base_revision:3,mutation_id:crypto.randomUUID()});
    assert.equal(older.status,'conflict');
    assert.deepEqual(older.record,futureResult.record);
    const tied=await push({...future,page:9,base_revision:3,mutation_id:crypto.randomUUID()});
    assert.equal(tied.status,'conflict','already committed operation wins timestamp ties');
    assert.deepEqual(tied.record,futureResult.record);
    const altered=await push({...future,operation_at:future.operation_at+1});
    assert.equal(altered.status,'conflict','changing timestamp is not an exact retry');
    for(const invalid of [-1,0,1.5,'123',null]){
      assert.equal((await req('push',{changes:[{...op,operation_at:invalid}]})).status,400);
    }
    assert.deepEqual((await (await req('pull',{keys:[opKey]},'b')).json()).error,'sync_mode_inactive');
    assert.equal(first.record.operation_at,null,'legacy clients do not fabricate reading time');

    assert.equal((await req('pull',{keys:[key]},'b')).status,409);
    await db.prepare("INSERT INTO orna_settings VALUES ('b','orna_cloud',?)").bind(now).run();
    assert.deepEqual((await (await req('pull',{keys:[key]},'b')).json()).records,[]);
    assert.equal((await push(change,'b')).record.revision,1);
    assert.equal((await req('push',{changes:[{...change,page:0}]})).status,400);
    assert.equal((await req('push',{changes:[{...change,url:'https://private.example'}]})).status,400);
    assert.equal((await req('pull',{keys:[key,key]})).status,400);
    await db.prepare("UPDATE orna_settings SET sync_mode='off' WHERE user_id='a'").run();
    assert.equal((await req('push',{changes:[{...other,base_revision:2,mutation_id:crypto.randomUUID()}]})).status,409);
    assert.equal((await req('pull',{keys:[key]})).status,409);
    assert.equal((await db.prepare("SELECT page FROM orna_progress WHERE user_id='a' AND record_key=?").bind(key).first()).page,25);
    await db.prepare('DELETE FROM user WHERE id=?').bind('a').run();
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_settings WHERE user_id=?').bind('a').first()).n,0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_progress WHERE user_id=?').bind('a').first()).n,0);
  }finally{await mf.dispose();}
});
