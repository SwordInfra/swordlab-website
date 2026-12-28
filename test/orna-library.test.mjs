import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest} from '../src/shared/auth/extension.mjs';
import {setAccountGrant,getEntitlements} from '../src/products/orna/billing.mjs';

const keyFor=(user,p)=>createHash('sha256').update(JSON.stringify(['orna-library-v1',user,p.kind==='category'?'category':p.source,p.kind==='category'?p.id:p.source==='local_pdf'?p.local_id:p.url])).digest('base64url');
const record=(url='https://example.test/book.pdf',source='online_pdf')=>({kind:'record',source,url,local_id:null,content_hash:null,title:'A book',category_id:null,reading_status:'reading',created_at:100});
const category=()=>({kind:'category',id:crypto.randomUUID(),name:'Books'});
const mutation=(payload,user='a',base_revision=0)=>({key:keyFor(user,payload),payload,base_revision,mutation_id:crypto.randomUUID()});

test('Orna library: plain metadata, consent, account isolation, incremental enumeration, CAS and deletion',async t=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},compatibilityDate:'2026-10-26'}));
  try {
    const db=await mf.getD1Database('AUTH_DB');
    for(const file of ['0001_auth.sql','0002_extension.sql','0003_orna_progress.sql','0004_orna_settings.sql','0005_orna_library.sql','0006_orna_pdf_storage.sql','0007_orna_online_pdf_preference.sql','0043_orna_reader_preference.sql','0008_orna_pdf_objects.sql','0009_orna_pdf_generation.sql','0010_orna_pdf_storage_usage.sql','0045_orna_pdf_provider_settings.sql','0011_orna_pdf_metadata.sql','0012_orna_device_sessions.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0019_orna_library_field_times.sql','0023_orna_paddle_live_management.sql','0025_orna_admin_grants.sql','0029_orna_online_leases.sql','0028_orna_pdf_upload_reservations.sql','0042_orna_cloud_reset.sql','0052_orna_account_reading_reset.sql']){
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
    const req=(op,body,user='a')=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/library/'+op,{method:'POST',headers:{'content-type':'application/json',...(user?{authorization:'Bearer '+user.repeat(43)}:{})},body:JSON.stringify(body)}),env,{});
    const read=async(op,body,user='a')=>{const r=await req(op,body,user);assert.equal(r.status,200,await r.clone().text());return r.json();};
    assert.equal((await req('list',{after:0},null)).status,401);
    assert.equal((await req('list',{after:0})).status,409);
    await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES ('a','orna_cloud',?),('b','orna_cloud',?)").bind(now,now).run();
    assert.equal((await req('list',{after:0})).status,403);
    assert.equal((await req('push',{changes:[mutation(record())]})).status,403);
    assert.equal((await req('consent',{version:2})).status,400);
    assert.equal((await req('key',{})).status,404);
    assert.deepEqual(await read('consent',{version:1}),{version:1});
    await read('consent',{version:1},'b');
    const cat=category(), pdf={...record(),category_id:cat.id}, web=record('https://example.test/article#part','web');
    const local={...record('file:///Users/example/%E4%B8%AD%E6%96%87%20book.pdf','local_pdf'),local_id:crypto.randomUUID(),content_hash:Buffer.alloc(32,5).toString('base64url')};
    const change={...mutation(pdf),field_times:{title:100,category_id:101,reading_status:102}};
    assert.deepEqual((await read('list',{after:0})).records,[]);
    const first=(await read('push',{changes:[change]})).results[0];
    assert.equal(first.status,'applied');assert.equal(first.record.revision,1);
    assert.deepEqual(first.record.payload,pdf);
    assert.deepEqual(first.record.field_times,change.field_times);
    assert.deepEqual((await read('list',{after:0})).records[0].field_times,change.field_times);
    assert.equal((await read('push',{changes:[{...change,field_times:{title:999}}]})).results[0].status,'conflict');
    assert.deepEqual((await read('push',{changes:[change]})).results[0],first);
    const stored=await db.prepare("SELECT payload FROM orna_library WHERE user_id='a'").first();
    assert.deepEqual(JSON.parse(stored.payload),pdf);
    assert.deepEqual((await read('list',{after:0})).records,[first.record]);
    assert.deepEqual((await read('list',{after:first.record.sequence})).records,[]);
    assert.deepEqual((await read('list',{after:0},'b')).records,[]);
    assert.equal((await req('push',{changes:[change]},'b')).status,400);
    assert.equal((await read('push',{changes:[mutation(pdf,'b')]},'b')).results[0].status,'applied');
    const newItems=await read('push',{changes:[{...mutation(cat),field_times:{name:150}},mutation(web),mutation(local)]});
    assert.ok(newItems.results.every(r=>r.status==='applied'));
    assert.deepEqual(newItems.results[0].record.field_times,{name:150});
    assert.equal(newItems.results[1].record.field_times,null);
    assert.deepEqual((await read('list',{after:0})).records.map(r=>r.payload),[pdf,cat,web,local]);
    const renamed={...pdf,title:'Renamed',reading_status:'finished',category_id:null};
    const update={...mutation(renamed,'a',1),field_times:{title:200,category_id:201,reading_status:202}};
    const updated=(await read('push',{changes:[update]})).results[0];
    assert.deepEqual(updated.record.field_times,update.field_times);
    assert.deepEqual((await read('push',{changes:[{...update,field_times:{reading_status:202,title:200,category_id:201}}]})).results[0],updated);
    assert.equal(updated.record.revision,2);assert.deepEqual(updated.record.payload,renamed);
    const deletion={key:change.key,payload:null,base_revision:2,mutation_id:crypto.randomUUID(),deleted_at:300};
    const deleted=(await read('push',{changes:[deletion]})).results[0];
    assert.equal(deleted.status,'applied');assert.equal(deleted.record.payload,null);assert.equal(deleted.record.revision,3);assert.equal(deleted.record.field_times,null);
    assert.equal(deleted.record.deleted_at,300);
    assert.deepEqual((await read('push',{changes:[deletion]})).results[0],deleted);
    assert.equal((await read('push',{changes:[{...deletion,deleted_at:301}]})).results[0].status,'conflict');
    assert.equal((await read('push',{changes:[change]})).results[0].status,'conflict');
    assert.deepEqual((await read('list',{after:updated.record.sequence})).records,[deleted.record]);
    assert.equal((await read('push',{changes:[{...mutation(record('https://example.test/missing.pdf')),base_revision:3}]})).results[0].status,'conflict');
    assert.equal((await read('push',{changes:[{...mutation(record('https://example.test/missing.pdf')),payload:null}]})).results[0].status,'conflict');
    // Rebased stale metadata cannot resurrect the deleted logical record.
    const stale={...mutation({...renamed,title:'Stale edit'},'a',3),field_times:{title:350}};
    assert.deepEqual((await read('push',{changes:[stale]})).results[0].record,deleted.record);
    assert.equal((await read('push',{changes:[stale]})).results[0].status,'conflict');
    const olderDelete={...deletion,base_revision:3,deleted_at:299,mutation_id:crypto.randomUUID()};
    assert.equal((await read('push',{changes:[olderDelete]})).results[0].status,'conflict');
    const {deleted_at:ignored,...untimed}=olderDelete;
    assert.equal((await read('push',{changes:[untimed]})).results[0].status,'conflict');
    const tied=mutation({...pdf,created_at:300},'a',3);
    assert.equal((await read('push',{changes:[tied]})).results[0].status,'conflict');
    const readd=mutation({...pdf,created_at:400},'a',3);
    const restored=(await read('push',{changes:[readd]})).results[0];
    assert.equal(restored.status,'applied');
    assert.equal(restored.record.deleted_at,undefined);
    const delayed={...deletion,base_revision:4,mutation_id:crypto.randomUUID()};
    assert.equal((await read('push',{changes:[delayed]})).results[0].status,'conflict');
    const finalDelete={...delayed,deleted_at:500,mutation_id:crypto.randomUUID()};
    assert.equal((await read('push',{changes:[finalDelete]})).results[0].status,'applied');
    const extra=Array.from({length:22},()=>mutation(category()));
    await read('push',{changes:extra.slice(0,20)});await read('push',{changes:extra.slice(20)});
    const page1=await read('list',{after:0});assert.equal(page1.records.length,20);assert.equal(page1.has_more,true);
    const removed={...extra[0],payload:null,base_revision:1,mutation_id:crypto.randomUUID()};
    await read('push',{changes:[removed]});
    const page2=await read('list',{after:page1.next_cursor});assert.equal(page2.has_more,false);
    assert.ok(page2.records.some(r=>r.key===removed.key&&r.payload===null));
    assert.equal(new Set([...page1.records,...page2.records].map(r=>r.key)).size,26);
    const writes=await Promise.all([1,2].map(i=>read('push',{changes:[mutation({...extra[1].payload,name:'New '+i},'a',1)]})));
    assert.deepEqual(writes.map(w=>w.results[0].status).sort(),['applied','conflict']);
    assert.ok(writes.every(w=>w.results[0].record.revision===2));
    await t.test('last read survives old writers, retries and concurrent CAS, scoped to one record lifetime',async()=>{
      const push=async c=>(await read('push',{changes:[c]},'b')).results[0];
      const list=async after=>(await read('list',{after},'b')).records;
      const change=(revision,fields={})=>({...mutation(pdf,'b',revision),...fields});
      const [initial]=await list(0);
      assert.equal('last_read_at' in initial,false);
      const first=await push(change(1,{last_read_at:200,field_times:{title:110}}));
      assert.equal(first.status,'applied');
      assert.deepEqual(first.record.payload,pdf);
      assert.deepEqual(first.record.field_times,{title:110});
      assert.equal(first.record.last_read_at,200);
      assert.deepEqual(await list(initial.sequence),[first.record]);

      const legacy=change(2);
      const kept=await push(legacy);
      assert.equal(kept.record.last_read_at,200);
      assert.equal(kept.record.field_times,null);
      assert.deepEqual(await push(legacy),kept);
      const older=change(3,{last_read_at:150,field_times:{reading_status:210,title:110}});
      const merged=await push(older);
      assert.equal(merged.status,'applied');
      assert.equal(merged.record.last_read_at,200);
      assert.deepEqual(merged.record.field_times,older.field_times);
      assert.deepEqual(await push({...older,field_times:{title:110,reading_status:210}}),merged);
      assert.equal((await push({...older,last_read_at:149})).status,'conflict');
      assert.equal((await push({...older,last_read_at:200})).status,'conflict');

      const updates=[250,300].map(last_read_at=>change(4,{last_read_at}));
      const race=await Promise.all(updates.map(push));
      assert.deepEqual(race.map(r=>r.status).sort(),['applied','conflict']);
      assert.deepEqual(race[0].record,race[1].record);
      const retry=await push({...updates[race.findIndex(r=>r.status==='conflict')],base_revision:5});
      assert.equal(retry.status,'applied');
      assert.equal(retry.record.last_read_at,300);
      assert.equal(retry.record.field_times,null);
      assert.deepEqual(await list(merged.record.sequence),[retry.record]);
      const replacement=await push(change(6,{payload:{...pdf,created_at:350}}));
      assert.equal(replacement.status,'applied');
      assert.equal('last_read_at' in replacement.record,false);
      await push(change(7,{payload:replacement.record.payload,last_read_at:360}));
      const removed=await push(change(8,{payload:null,deleted_at:370}));
      assert.equal(removed.status,'applied');
      assert.equal('last_read_at' in removed.record,false);
      const restored=await push(change(9,{payload:{...pdf,created_at:400}}));
      assert.equal(restored.status,'applied');
      assert.equal('last_read_at' in restored.record,false);
    });
    for(const bad of [
      ...[null,0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'200'].map(last_read_at=>({...change,last_read_at})),
      {...change,field_times:{last_read_at:200}}, {...change,payload:{...pdf,last_read_at:200}},
      {...deletion,last_read_at:200}, {...mutation(cat),last_read_at:200},
      {...change,field_times:{title:-1}}, {...change,field_times:{title:0}},
      {...change,field_times:{title:1.5}}, {...change,field_times:{name:12}},
      {...change,field_times:{title:'12'}}, {...change,field_times:[]},
      {...deletion,deleted_at:0}, {...deletion,deleted_at:-1}, {...deletion,deleted_at:1.5},
      {...deletion,deleted_at:'123'}, {...change,deleted_at:123},
      {...deletion,field_times:{title:12}}, {...mutation(cat),field_times:{title:12}},
      {...change,payload:'not an object'}, {...change,user_id:'b'},
      {...change,key:'x'.repeat(43)}, {...change,payload:{...pdf,url:'file:///private/book.pdf'}},
      {...change,payload:{...pdf,title:'x'.repeat(1025)}},
      {...change,payload:{...pdf,progress:{page:1}}},
      {...change,payload:{...pdf,url:'https://user:password@example.test/a.pdf'}},
      {...mutation(local),payload:{...local,url:'https://example.test/private.pdf'}},
      {...mutation(local),payload:{...local,url:'file://remote-host/private.pdf'}},
      {...mutation(local),payload:{...local,url:'file:///private/book.pdf#page=2'}},
      {...mutation(local),payload:{...local,url:'file:///private/not-pdf.txt'}},
      {...change,payload:{...pdf,reading_status:'invalid'}}
    ])assert.equal((await req('push',{changes:[bad]})).status,400);
    assert.equal((await req('push',{changes:[change,change]})).status,400);
    assert.equal((await req('list',{after:-1})).status,400);
    assert.equal((await req('list',{after:Number.MAX_SAFE_INTEGER})).status,400);
    const large=Array.from({length:20},(_,i)=>mutation({...record('https://example.test/'+i+'/'+'a'.repeat(4000)+'.pdf'),title:'x'.repeat(1000)}));
    assert.ok(JSON.stringify({changes:large}).length>16384);
    assert.ok((await read('push',{changes:large})).results.every(r=>r.status==='applied'));
    // Historical tombstones do not consume active-record slots.
    const seq=(await db.prepare("SELECT sequence FROM orna_library_state WHERE user_id='a'").first()).sequence;
    const count=(await db.prepare("SELECT COUNT(*) AS n FROM orna_library WHERE user_id='a'").first()).n;
    await db.prepare(`WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<?)
      INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at)
      SELECT 'a',printf('%043d',n),NULL,1,?+n,?,? FROM nums`).bind(5000-count,seq,crypto.randomUUID(),now).run();
    await db.prepare("UPDATE orna_library_state SET sequence=? WHERE user_id='a'").bind(seq+5000-count).run();
    assert.equal((await read('push',{changes:[mutation(category())]})).results[0].status,'applied');
    assert.equal((await read('push',{changes:[mutation({...cat,name:'Still writable'},'a',1)]})).results[0].status,'applied');
    // Disabling does not erase data and blocks all library operations.
    await db.prepare("UPDATE orna_settings SET sync_mode='off' WHERE user_id='a'").run();
    for(const [op,body] of [['list',{after:0}],['consent',{version:1}],['push',{changes:[change]}]])assert.equal((await req(op,body)).status,409);
    await db.prepare("UPDATE orna_settings SET sync_mode='orna_cloud' WHERE user_id='a'").run();
    assert.ok((await read('list',{after:0})).records.length);
    await db.prepare("DELETE FROM user WHERE id='a'").run();
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_library WHERE user_id='a'").first()).n,0);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_library_state WHERE user_id='a'").first()).n,0);
    assert.equal((await read('list',{after:0},'b')).records.length,1);
  }finally{await mf.dispose();}
});

test('commercial Plus active record quota is atomic and excludes categories/tombstones',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'quota'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB');
    for(const file of ['0001_auth.sql','0002_extension.sql','0003_orna_progress.sql','0004_orna_settings.sql','0005_orna_library.sql','0006_orna_pdf_storage.sql','0007_orna_online_pdf_preference.sql','0043_orna_reader_preference.sql','0008_orna_pdf_objects.sql','0009_orna_pdf_generation.sql','0010_orna_pdf_storage_usage.sql','0045_orna_pdf_provider_settings.sql','0011_orna_pdf_metadata.sql','0012_orna_device_sessions.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0017_orna_progress_operation_time.sql','0019_orna_library_field_times.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0035_orna_retention_deadline.sql','0023_orna_paddle_live_management.sql','0025_orna_admin_grants.sql','0029_orna_online_leases.sql','0028_orna_pdf_upload_reservations.sql','0042_orna_cloud_reset.sql','0052_orna_account_reading_reset.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const now=Date.now(),expires=new Date(now+3600000).toISOString();
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
    for(const user of ['a','b']){
      await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
      await db.prepare('INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
      await seedDevice(db,user.repeat(43),'a'.repeat(32),user,now+3600000);
      await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES (?,'orna_cloud',?)").bind(user,now).run();
      await db.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at,sequence) VALUES (?,1,?,1001)').bind(user,now).run();
      await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'plus','active',?,?,0,?)").bind(user,now-1000,now+3600000,now).run();
    }
    await db.prepare(`WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<999)
      INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at)
      SELECT 'a',printf('%043d',n),?,1,n,?,? FROM nums`).bind(JSON.stringify(record()),crypto.randomUUID(),now).run();
    const insert=(user,key,payload,seq)=>db.prepare('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES (?,?,?,1,?,?,?)').bind(user,key,payload===null?null:JSON.stringify(payload),seq,crypto.randomUUID(),now).run();
    await insert('a','c'.repeat(43),category(),1000);
    const revived=mutation(record('https://example.test/revived.pdf'),'a',1);
    await insert('a',revived.key,null,1001);
    await insert('b','d'.repeat(43),record(),1);
    const push=async(changes,user='a')=>{
      const r=await worker.fetch(new Request('https://swordlab.dev/api/orna/v1/library/push',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+user.repeat(43)},body:JSON.stringify({changes})}),env,{});
      assert.equal(r.status,200,await r.clone().text());return (await r.json()).results;
    };
    const count=async()=> (await db.prepare("SELECT COUNT(*) AS n FROM orna_library WHERE user_id='a' AND json_extract(payload,'$.kind')='record'").first()).n;
    const changes=[1,2].map(i=>mutation(record('https://example.test/quota-'+i+'.pdf')));
    const results=(await Promise.all(changes.map(c=>push([c])))).flat();
    assert.deepEqual(results.map(r=>r.status).sort(),['applied','quota']);
    assert.equal(await count(),1000);
    const winner=changes[results.findIndex(r=>r.status==='applied')];
    assert.equal((await push([winner]))[0].status,'applied','retry does not consume capacity');
    assert.equal((await push([mutation({...winner.payload,title:'Edited'},'a',1)]))[0].status,'applied');
    assert.equal((await push([mutation(category())]))[0].status,'applied');
    const blocked=(await push([revived]))[0];
    assert.equal(blocked.status,'quota','resurrection consumes an active record');
    assert.equal(blocked.record.payload,null);
    assert.equal(Object.hasOwn(blocked.record,'plan_quota_blocked'),false);
    assert.equal((await push([{...revived,base_revision:2}]))[0].status,'conflict');
    assert.equal((await push([mutation(record('https://example.test/other.pdf'),'b')],'b'))[0].status,'applied');
    const deletion={key:winner.key,payload:null,base_revision:2,mutation_id:crypto.randomUUID(),deleted_at:now};
    assert.equal((await push([deletion]))[0].status,'applied');
    assert.equal(await count(),999);
    assert.equal((await push([revived]))[0].status,'applied');
    assert.equal(await count(),1000);
    const over=mutation(record('https://example.test/over.pdf'));
    await db.prepare("UPDATE orna_subscriptions SET plan='pro' WHERE user_id='a'").run();
    assert.equal((await push([over]))[0].status,'applied','Pro has no record limit');
    await db.prepare("UPDATE orna_subscriptions SET plan='plus' WHERE user_id='a'").run();
    assert.equal((await push([mutation({...over.payload,title:'Still editable'},'a',1)]))[0].status,'applied','downgraded over-quota records remain editable');
    await db.prepare("UPDATE orna_subscriptions SET pending_downgrade_at=? WHERE user_id='a'").bind(now+1800000).run();
    assert.equal((await push([mutation(record('https://example.test/pending.pdf'))]))[0].status,'applied','scheduled downgrade retains Pro until effective time');
    await db.prepare("UPDATE orna_subscriptions SET pending_downgrade_at=? WHERE user_id='a'").bind(now-1).run();
    assert.equal((await push([mutation(record('https://example.test/after.pdf'))]))[0].status,'quota');
    // Complimentary Pro raises a paid Plus entitlement and bypasses its quota.
    assert.equal(await setAccountGrant(db,'a',{plan:'pro',ends_at:now+1800000,reason:'quota test'},'admin'),true);
    assert.equal((await getEntitlements(db,'a')).effective_plan,'pro');
    assert.equal((await push([mutation(record('https://example.test/grant-pro.pdf'))]))[0].status,'applied');
    // Natural expiry returns to the still-active paid Plus quota.
    await db.prepare("UPDATE orna_admin_grants SET started_at=?,ends_at=? WHERE user_id='a'").bind(now-10000,now-1).run();
    assert.equal((await getEntitlements(db,'a')).effective_plan,'plus');
    assert.equal((await push([mutation(record('https://example.test/grant-expired.pdf'))]))[0].status,'quota');
    // A gifted Plus plan has exactly the same record limit as paid Plus.
    await db.prepare("UPDATE orna_subscriptions SET status='canceled' WHERE user_id='a'").run();
    assert.equal(await setAccountGrant(db,'a',{plan:'plus',ends_at:now+1800000,reason:'quota test'},'admin'),true);
    assert.equal((await getEntitlements(db,'a')).effective_plan,'plus');
    assert.equal((await push([mutation(record('https://example.test/grant-plus.pdf'))]))[0].status,'quota');
    await setAccountGrant(db,'a',{plan:'free',ends_at:null,reason:'reset fixture'},'admin');
    await db.prepare("UPDATE orna_subscriptions SET status='active' WHERE user_id='a'").run();
    await db.prepare("INSERT INTO orna_trials(user_id,started_at,ends_at) VALUES ('a',?,?)").bind(now-1000,now-1000+7*86400000).run();
    assert.equal((await push([mutation(record('https://example.test/overlap.pdf'))]))[0].status,'quota','paid Plus takes precedence over trial');
    await db.prepare("UPDATE orna_subscriptions SET status='canceled' WHERE user_id='a'").run();
    assert.equal((await push([mutation(record('https://example.test/trial.pdf'))]))[0].status,'applied','active trial has Pro record entitlement');
    await db.prepare("UPDATE orna_subscriptions SET status='active',plan='pro',pending_downgrade_at=NULL WHERE user_id='a'").run();
    assert.equal((await push([mutation(record('https://example.test/pro.pdf'))]))[0].status,'applied');
    // Pro can exceed 5,000 active records. Plus can continue to add
    // active records even after accumulating 5,000 historical tombstones.
    for(const [user,payload] of [['a',JSON.stringify(record())],['b',null]]){
      const sequence=(await db.prepare('SELECT sequence FROM orna_library_state WHERE user_id=?').bind(user).first()).sequence;
      await db.prepare(`WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<5000)
        INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at)
        SELECT ?, 'X'||printf('%042d',n),?,1,?+n,?,? FROM nums`).bind(user,payload,sequence,crypto.randomUUID(),now).run();
      await db.prepare('UPDATE orna_library_state SET sequence=? WHERE user_id=?').bind(sequence+5000,user).run();
      await db.prepare(`WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<5000)
        INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at)
        SELECT ?,printf('%043d',n),1,1,?,?,? FROM nums`).bind(user,crypto.randomUUID(),crypto.randomUUID(),now).run();
    }
    const proNew=mutation(record('https://example.test/pro-large.pdf'));
    const plusNew=mutation(record('https://example.test/plus-long-lived.pdf'),'b');
    const progress=async(user,key,page=2,base_revision=0)=>{
      const change={key,page,base_revision,device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()};
      const response=await worker.fetch(new Request('https://swordlab.dev/api/orna/v1/progress/push',{method:'POST',headers:{authorization:'Bearer '+user.repeat(43),'content-type':'application/json'},body:JSON.stringify({changes:[change]})}),env,{});
      assert.equal(response.status,200,await response.clone().text());return (await response.json()).results[0];
    };
    assert.equal((await push([proNew]))[0].status,'applied');
    assert.equal((await push([plusNew],'b'))[0].status,'applied');
    assert.ok(await count()>5000);
    assert.equal((await progress('a','p'.repeat(43))).status,'applied');
    assert.equal((await progress('b','q'.repeat(43))).status,'applied');
    assert.equal((await progress('b','q'.repeat(43),9,1)).record.page,9);
  }finally{await mf.dispose();}
});
