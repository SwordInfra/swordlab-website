import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {clearStatus,beginClear,clearBatch,CLEAR_BATCH_SIZE} from '../src/products/orna/cloud-clear.mjs';

const secret='test-only-clear-secret-not-production-0123456789';
const now=1700000000000;
const session=(id='a',sid='session-a')=>({user:{id,emailVerified:true},session:{id:sid}});
const key=n=>String(n).padStart(43,'0');
async function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for(const name of ['0001_auth','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0045_orna_pdf_provider_settings','0011_orna_pdf_metadata','0017_orna_progress_operation_time','0019_orna_library_field_times','0028_orna_pdf_upload_reservations','0041_orna_cloud_export','0042_orna_cloud_reset','0050_orna_reading_activity','0052_orna_account_reading_reset'])db.exec(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8'));
  for(const id of ['a','b','empty']){
    db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,1,1)').run(id,id,id+'@test.invalid');
    if(id!=='empty'){
      db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference) VALUES (?,'orna_cloud',100,1,1,'cloud')").run(id);
      db.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at) VALUES (?,1,1)').run(id);
    }
  }
  const adapter={
    prepare(sql){return {bind(...args){return {sql,args,async first(){return db.prepare(sql).get(...args)||null;},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}};}};}};},
    async batch(stmts){
      db.exec('BEGIN');
      try{
        const rows=stmts.map(({sql,args})=>{
          const statement=db.prepare(sql);
          if(/^\s*(?:SELECT|WITH)\b/i.test(sql)||/\bRETURNING\b/i.test(sql))return {results:statement.all(...args)};
          return {results:[],meta:{changes:Number(statement.run(...args).changes)}};
        });
        db.exec('COMMIT');return rows;
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
  };
  const record=db.prepare('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES (?,?,?,1,?,?,1)');
  const progress=db.prepare('INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at) VALUES (?,?,2,1,?,?,1)');
  const fill=(id,n)=>{
    db.exec('BEGIN');
    for(let i=1;i<=n;i++){
      record.run(id,key(i),i%3===0?null:JSON.stringify({kind:'category',id:'category-'+i,name:'Books'}),i,'m'.repeat(36));
      progress.run(id,key(i+n), 'd'.repeat(36),'m'.repeat(36));
    }
    db.exec('COMMIT');
  };
  const objects=(id)=>{
    db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES (?,?,?,1)').run(id+'-pdf',id,key(1));
    db.prepare('INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES (?,?,?,?)').run(id,key(1),id+'-pdf','book.pdf');
    db.prepare('UPDATE orna_pdf_objects SET committed=1,size_bytes=100 WHERE object_key=?').run(id+'-pdf');
    db.prepare('INSERT INTO orna_cover_objects(object_key,user_id,created_at,committed) VALUES (?,?,1,1)').run(id+'-cover',id);
    db.prepare('INSERT INTO orna_pdf_metadata(user_id,record_key,page_count,cover_key,cover_size) VALUES (?,?,3,?,10)').run(id,key(1),id+'-cover');
    db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES (?,?,?,?)').run(id+'-pending',id,key(2),now);
    db.prepare('INSERT INTO orna_pdf_upload_parts(object_key,part_number,size_bytes) VALUES (?,1,10)').run(id+'-pending');
  };
  return {db,adapter,fill,objects};
}
const begin=async(db,s=session(),at=now)=>{
  const {reset_version,settings_updated_at,scope,clearing}=await clearStatus(db,s);
  return beginClear(db,secret,s,{reset_version,settings_updated_at,scope,expected_clearing:clearing,expected_user_id:s.user.id},at);
};
const row=(db,table,id='a')=>db.prepare('SELECT * FROM '+table+' WHERE user_id=?').all(id);

test('clear starts atomically with settings CAS and no deletion; Off and Free users can clear; only reauthorization resumes',async()=>{
  const {db,adapter,fill}=await fixture();try{
    fill('a',2);
    const old=await clearStatus(adapter,session());
    assert.deepEqual(old,{user_id:'a',scope:'all_reading_data',reset_version:0,clearing:false,settings_updated_at:100,remaining:{catalog:2,progress:2,uploads:0,activity:0}});
    await assert.rejects(beginClear(adapter,secret,session(),{scope:'all_reading_data',expected_user_id:'a',expected_clearing:false,reset_version:0,settings_updated_at:99},now),/clear_changed/);
    await assert.rejects(beginClear(adapter,secret,session('b'),{...old,expected_clearing:false,expected_user_id:'a'},now),/clear_changed/);
    assert.equal(row(db,'orna_cloud_reset','b').length,0);
    assert.equal(row(db,'orna_cloud_reset').length,0);
    const started=await begin(adapter);
    assert.equal(started.reset_version,1);assert.equal(started.clearing,true);assert.ok(started.token);
    assert.deepEqual(started.remaining,old.remaining);
    assert.equal(row(db,'orna_settings')[0].sync_mode,'orna_cloud');
    assert.equal(row(db,'orna_settings')[0].sync_local_pdfs,1);
    assert.equal(row(db,'orna_settings')[0].store_online_pdfs,1);
    assert.equal(row(db,'orna_settings')[0].updated_at,100);
    assert.equal(row(db,'orna_cloud_reset')[0].cleared_at,now);
    assert.equal(row(db,'orna_library').length,2);
    assert.throws(()=>db.prepare("UPDATE orna_settings SET sync_mode='orna_cloud' WHERE user_id='a'").run(),/clear_in_progress/);
    await assert.rejects(beginClear(adapter,secret,session(),{scope:'all_reading_data',expected_user_id:'a',expected_clearing:false,reset_version:0,settings_updated_at:100},now),/clear_changed/);
    const resumed=await begin(adapter,session('a','session-new'),now+1000);
    assert.equal(row(db,'orna_cloud_reset')[0].cleared_at,now);
    assert.equal(resumed.reset_version,1);assert.equal(resumed.settings_updated_at,started.settings_updated_at);
    const empty=await begin(adapter,session('empty','empty-session'));
    assert.equal(empty.reset_version,1);assert.equal(row(db,'orna_settings','empty').length,0);
    const done=await clearBatch(adapter,secret,session('empty','empty-session'),empty.token,now);
    assert.equal(done.clearing,false);assert.deepEqual(done.remaining,{catalog:0,progress:0,uploads:0,activity:0});
  }finally{db.close();}
});

test('interruption, replay and R2 journal retention; only the owner is detached, account settings remain',async()=>{
  const {db,adapter,fill,objects}=await fixture();try{
    fill('a',CLEAR_BATCH_SIZE+2);fill('b',3);objects('a');objects('b');
    const started=await begin(adapter);
    const first=await clearBatch(adapter,secret,session(),started.token,now);
    assert.equal(first.clearing,true);
    assert.deepEqual(first.remaining,{catalog:2,progress:2,uploads:0,activity:0});
    assert.equal(row(db,'orna_pdf_objects').length,2);assert.equal(row(db,'orna_cover_objects').length,1);
    assert.equal(row(db,'orna_pdf_objects').find(x=>x.object_key==='a-pending').upload_closed,1);
    assert.equal(row(db,'orna_pdf_storage').length,0);assert.equal(row(db,'orna_pdf_metadata').length,0);
    assert.equal(db.prepare("SELECT orna_storage_bytes FROM user WHERE id='a'").get().orna_storage_bytes,0);
    // No more batches arrive: no detached data is re-created, no scheduled continuation.
    assert.deepEqual((await clearStatus(adapter,session())).remaining,first.remaining);
    const done=await clearBatch(adapter,secret,session(),started.token,now+1);
    assert.equal(done.clearing,false);assert.deepEqual(done.remaining,{catalog:0,progress:0,uploads:0,activity:0});
    assert.equal(row(db,'orna_library_state').length,1,'keep ordinary sync consent and cursor');
    assert.deepEqual(await clearBatch(adapter,secret,session(),started.token,now+2),done);
    assert.equal(row(db,'orna_library','b').length,3);
    assert.equal(row(db,'orna_progress','b').length,3);
    assert.equal(row(db,'orna_pdf_storage','b').length,1);
    assert.equal(row(db,'orna_pdf_metadata','b').length,1);
    assert.equal(row(db,'orna_pdf_objects','b').find(x=>x.object_key==='b-pending').upload_closed,0);
    // Recreated data is not affected by completed token replay.
    db.prepare("UPDATE orna_settings SET sync_mode='orna_cloud' WHERE user_id='a'").run();
    fill('a',1);
    assert.deepEqual(await clearBatch(adapter,secret,session(),started.token,now+3),done);
    assert.equal(row(db,'orna_library').length,1);
    const second=await begin(adapter,session(),now+1000);
    assert.equal(second.reset_version,2);
    await assert.rejects(clearBatch(adapter,secret,session(),started.token,now+1000),/clear_changed/);
    assert.equal(row(db,'orna_library').length,1);
  }finally{db.close();}
});

test('rejects expired, altered, cross-account and cross-session clear capability',async()=>{
  const {db,adapter,fill}=await fixture();try{
    fill('a',1);const started=await begin(adapter);
    for(const s of [session('b','session-b'),session('a','other-session'),{user:{id:'a',emailVerified:false},session:{id:'session-a'}}])await assert.rejects(clearBatch(adapter,secret,s,started.token,now),/clear_authorization_invalid/);
    await assert.rejects(clearBatch(adapter,secret,session(),started.token+'x',now),/clear_authorization_invalid/);
    await assert.rejects(clearBatch(adapter,secret,session(),started.token,now+901000),/clear_authorization_invalid/);
    assert.equal(row(db,'orna_library').length,1);
    const fresh=await begin(adapter,session(),now+901000);
    assert.equal(fresh.reset_version,1);
    assert.equal((await clearBatch(adapter,secret,session(),fresh.token,now+901000)).clearing,false);
  }finally{db.close();}
});

test('transaction rollback, response loss, concurrent tabs and large 10k/50k libraries',async()=>{
  for(const n of [10000,50000]){
    const {db,adapter,fill}=await fixture();try{
      fill('a',n);const started=await begin(adapter);
      db.exec("CREATE TRIGGER fixture_fail BEFORE DELETE ON orna_progress WHEN OLD.user_id='a' BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
      await assert.rejects(clearBatch(adapter,secret,session(),started.token,now),/fixture failure/);
      assert.deepEqual((await clearStatus(adapter,session())).remaining,{catalog:n,progress:n,uploads:0,activity:0});
      db.exec('DROP TRIGGER fixture_fail');
      // The committed response is lost; retry operates on the remaining rows.
      await clearBatch(adapter,secret,session(),started.token,now);
      let previous=n-CLEAR_BATCH_SIZE;
      let current;
      do{
        const results=await Promise.all([clearBatch(adapter,secret,session(),started.token,now),clearBatch(adapter,secret,session(),started.token,now)]);
        current=await clearStatus(adapter,session());
        assert.ok(previous-current.remaining.catalog<=2*CLEAR_BATCH_SIZE);
        assert.ok(current.remaining.catalog<=previous);
        previous=current.remaining.catalog;
        assert.ok(results.every(x=>x.reset_version===1));
      }while(current.clearing);
      assert.deepEqual(current.remaining,{catalog:0,progress:0,uploads:0,activity:0});
    }finally{db.close();}
  }
});

test('Miniflare D1 executes the additive migration and transactional clear engine; empty reset invalidates old export',async()=>{
  const {Miniflare,convertV4MiniflareOptions}=await import('miniflare');
  const {beginExport,exportPage}=await import('../src/products/orna/cloud-export.mjs');
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'clear-engine'},compatibilityDate:'2026-11-28'}));
  try{
    const db=await mf.getD1Database('AUTH_DB');
    for(const name of ['0001_auth','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0045_orna_pdf_provider_settings','0011_orna_pdf_metadata','0017_orna_progress_operation_time','0019_orna_library_field_times','0028_orna_pdf_upload_reservations','0041_orna_cloud_export','0042_orna_cloud_reset','0050_orna_reading_activity','0052_orna_account_reading_reset']){
      const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    await db.prepare("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('a','Reader','reader@test.invalid',1,1,1)").run();
    const download=await beginExport(db,secret,session(),now);
    const clear=await begin(db);
    assert.equal(clear.reset_version,1);assert.equal(clear.clearing,true);
    await assert.rejects(exportPage(db,secret,session(),download.next,now),/export_changed/);
    const finished=await clearBatch(db,secret,session(),clear.token,now);
    assert.deepEqual(finished,{user_id:'a',scope:'all_reading_data',reset_version:1,clearing:false,remaining:{catalog:0,progress:0,uploads:0,activity:0}});
    assert.deepEqual(await clearBatch(db,secret,session(),clear.token,now),finished);
    const status=await clearStatus(db,session());
    assert.equal(status.clearing,false);
    assert.equal(status.settings_updated_at,null);
    assert.equal(await db.prepare("SELECT sync_mode FROM orna_settings WHERE user_id='a'").first(),null);
    await db.prepare("INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at) VALUES ('a',?,3,1,?,?,1)").bind(key(1),'d'.repeat(36),'m'.repeat(36)).run();
    const next=await begin(db,session(),now+1000);
    assert.equal(next.reset_version,2);
    assert.equal((await clearBatch(db,secret,session(),next.token,now+1000)).clearing,false);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_progress WHERE user_id='a'").first()).n,0);
  }finally{await mf.dispose();}
});

test('existing GC retries object failures without detaching the remaining live catalog after browser interruption',async()=>{
  const {collectPdfGarbage}=await import('../src/products/orna/pdf-storage.mjs');
  const {collectCoverGarbage}=await import('../src/products/orna/pdf-metadata.mjs');
  const {db,adapter,fill,objects}=await fixture();try{
    fill('a',CLEAR_BATCH_SIZE+2);fill('b',3);objects('a');objects('b');
    db.prepare("INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES ('a-live','a',?,1)").run(key(CLEAR_BATCH_SIZE+1));
    db.prepare("INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES ('a',?,'a-live','live.pdf')").run(key(CLEAR_BATCH_SIZE+1));
    db.prepare("UPDATE orna_pdf_objects SET committed=1,size_bytes=200 WHERE object_key='a-live'").run();
    const started=await begin(adapter);
    const partial=await clearBatch(adapter,secret,session(),started.token,now);
    assert.equal(partial.clearing,true);
    const stored=new Set(['a-pdf','a-cover','a-live','a-pending','b-pdf','b-cover','b-pending']);
    let fail=true;
    const bucket={async delete(keys){if(fail)throw Error('fixture R2 unavailable');for(const k of [].concat(keys))stored.delete(k);}};
    await assert.rejects(collectPdfGarbage(adapter,bucket,'a',now),/fixture R2 unavailable/);
    await assert.rejects(collectCoverGarbage(adapter,bucket,'a',now),/fixture R2 unavailable/);
    assert.equal(row(db,'orna_pdf_objects').length,3);
    assert.equal(row(db,'orna_cover_objects').length,1);
    fail=false;
    await collectPdfGarbage(adapter,bucket,'a',now);
    await collectCoverGarbage(adapter,bucket,'a',now);
    assert.deepEqual([...stored].sort(),['a-live','a-pending','b-cover','b-pdf','b-pending']);
    await collectPdfGarbage(adapter,bucket,'a',now+3600001);
    assert.deepEqual([...stored].sort(),['a-live','b-cover','b-pdf','b-pending']);
    assert.equal(row(db,'orna_pdf_storage').length,1);
    assert.equal(row(db,'orna_library').length,2);
    assert.equal(row(db,'orna_progress').length,2);
    assert.deepEqual(await clearStatus(adapter,session()),{
      user_id:'a',scope:'all_reading_data',reset_version:1,clearing:true,settings_updated_at:started.settings_updated_at,remaining:partial.remaining
    });
    assert.equal(db.prepare("SELECT orna_storage_bytes FROM user WHERE id='a'").get().orna_storage_bytes,200);
  }finally{db.close();}
});

test('clear engine is never invoked by scheduled maintenance',async()=>{
  const worker=await readFile(new URL('../src/index.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(worker.slice(worker.indexOf('async scheduled(')),/beginClear\(|clearBatch\(/);
});

test('account clear removes global reading summaries and receipts in bounded batches without touching another owner',async()=>{
 const {db,adapter}=await fixture();try{
   for(const id of ['a','b']){
     db.prepare('INSERT INTO orna_reading_summary VALUES (?,?,?,?)').run(id,'ALL',30,1);
     for(let i=0;i<115;i++)db.prepare('INSERT INTO orna_reading_activity_receipt VALUES (?,?)').run(id,crypto.randomUUID());
   }
   const start=await begin(adapter);assert.equal(start.remaining.activity,116);
   const partial=await clearBatch(adapter,secret,session(),start.token,now);
   assert.equal(partial.clearing,true);assert.equal(partial.remaining.activity,15);
   const done=await clearBatch(adapter,secret,session(),start.token,now);
   assert.equal(done.clearing,false);assert.equal(done.remaining.activity,0);
   assert.equal(row(db,'orna_reading_activity_receipt','b').length,115);
   assert.equal(row(db,'orna_reading_summary','b').length,1);
 }finally{db.close();}
});

test('legacy cloud-only clear can finish without authorizing a device reset',async()=>{
  const {db,adapter,fill}=await fixture();try{
    fill('a',2);
    db.exec("INSERT INTO orna_cloud_reset(user_id,reset_version,clearing) VALUES ('a',7,1)");
    const status={...await clearStatus(adapter,session()),expected_clearing:true,expected_user_id:'a'};
    assert.equal(status.scope,'cloud_only');
    await assert.rejects(beginClear(adapter,secret,session(),{...status,scope:'all_reading_data'},now),/clear_changed/);
    const resumed=await begin(adapter);
    assert.equal(resumed.scope,'cloud_only');
    const done=await clearBatch(adapter,secret,session(),resumed.token,now);
    assert.equal(done.scope,'cloud_only');assert.equal(done.clearing,false);
    assert.equal(row(db,'orna_cloud_reset')[0].cleared_at,null);
    assert.equal((await clearStatus(adapter,session())).scope,'all_reading_data');
    await assert.rejects(beginClear(adapter,secret,session(),status,now),/clear_changed/);
    const next=await begin(adapter);
    assert.equal(next.reset_version,8);
    assert.equal(row(db,'orna_cloud_reset')[0].cleared_at,now);
  }finally{db.close();}
});

test('a stale resume cannot erase post-clear data and a server clock rollback cannot move the cutoff backwards',async()=>{
  const {db,adapter,fill}=await fixture();try{
    const start=await begin(adapter);
    const resume={...start,expected_clearing:true,expected_user_id:'a'};
    await clearBatch(adapter,secret,session(),start.token,now);
    fill('a',1);
    await assert.rejects(beginClear(adapter,secret,session(),resume,now+1000),/clear_changed/);
    assert.equal(row(db,'orna_library').length,1);
    assert.equal(row(db,'orna_cloud_reset')[0].reset_version,1);
    const next=await begin(adapter,session(),now-1000);
    assert.equal(next.reset_version,2);
    assert.equal(row(db,'orna_cloud_reset')[0].cleared_at,now);
  }finally{db.close();}
});

test('read-only sync uses a single read snapshot and rejects requests spanning a clear',async()=>{
  const {readingSnapshot}=await import('../src/products/orna/reading-reset.mjs');
  const {db,adapter,fill}=await fixture();try{
    fill('a',1);
    const read=version=>readingSnapshot(adapter,'a',version,[adapter.prepare('SELECT page FROM orna_progress WHERE user_id=?').bind('a')]);
    db.exec('PRAGMA query_only=ON');
    assert.equal((await read(0))[0].results.length,1);
    db.exec('PRAGMA query_only=OFF');
    const start=await begin(adapter);
    await assert.rejects(read(0),/clear_in_progress/);
    await clearBatch(adapter,secret,session(),start.token,now);
    fill('a',1);
    await assert.rejects(read(0),/reading_reset_required/);
    assert.equal((await read(1))[0].results.length,1);
  }finally{db.close();}
});
