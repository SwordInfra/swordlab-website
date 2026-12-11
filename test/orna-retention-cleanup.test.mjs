import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {DatabaseSync} from 'node:sqlite';
import {runRetentionCleanup,purgeRetentionBatch} from '../src/products/orna/retention-cleanup.mjs';
import {collectPdfGarbage} from '../src/products/orna/pdf-storage.mjs';
import {collectCoverGarbage} from '../src/products/orna/pdf-metadata.mjs';
import {CLOUD_RETENTION_MS} from '../src/products/orna/cloud-retention.mjs';
import worker from '../src/index.mjs';

const DAY=86400000, now=Date.now(), loss=now-61*DAY, due=loss+CLOUD_RETENTION_MS;
const files=(await readdir(new URL('../migrations/auth/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort();
async function migrations(db){
  for(const file of files){
    const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
    for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
}
const key=i=>String(i).padStart(43,'0');
const run=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const count=async(db,table,id)=>(await db.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE user_id=?').bind(id).first()).n;
async function account(db,id,{deadline=due,history=true}={}){
  await run(db,'INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)',id,id,id+'@example.test',loss,loss);
  if(history)await run(db,'INSERT INTO orna_trials(user_id,started_at,ends_at) VALUES (?,?,?)',id,loss-7*DAY,loss);
  if(deadline!==null)await run(db,'INSERT INTO orna_cloud_retention(user_id,lost_at,checked_at,records_delete_at) VALUES (?,?,?,?)',id,deadline-CLOUD_RETENTION_MS,now,deadline);
  await run(db,'INSERT INTO orna_library_state(user_id,consent_version,consented_at,sequence) VALUES (?,1,?,0)',id,loss);
}
async function record(db,id,i){
  const k=key(i),pdf=id+'/pdf/'+k,cover=id+'/cover/'+k;
  await db.batch([
    db.prepare('UPDATE orna_library_state SET sequence=sequence+1 WHERE user_id=?').bind(id),
    db.prepare("INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at,pdf_generation) SELECT ?,?,'{\"kind\":\"record\"}',1,sequence,?,?,? FROM orna_library_state WHERE user_id=?").bind(id,k,crypto.randomUUID(),loss,crypto.randomUUID(),id),
    db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES (?,?,?,?)').bind(pdf,id,k,loss),
    db.prepare('INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES (?,?,?,?)').bind(id,k,pdf,'sample.pdf'),
    db.prepare('UPDATE orna_pdf_objects SET committed=1,size_bytes=10 WHERE object_key=?').bind(pdf),
    db.prepare('INSERT INTO orna_cover_objects(object_key,user_id,created_at,committed) VALUES (?,?,?,1)').bind(cover,id,loss),
    db.prepare('INSERT INTO orna_pdf_metadata(user_id,record_key,page_count,cover_key,cover_size) VALUES (?,?,2,?,3)').bind(id,k,cover),
    db.prepare('INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at) VALUES (?,?,1,1,?,?,?)').bind(id,k,crypto.randomUUID(),crypto.randomUUID(),loss)
  ]);
  return {pdf,cover,k};
}
const usage=async(db,id)=>(await db.prepare('SELECT orna_storage_bytes AS n FROM user WHERE id=?').bind(id).first()).n;
test('dry run is read-only; bounded detach preserves other accounts and hands immutable keys to existing GC',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'retention-gc'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-11-28'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
    await migrations(db);
    for(const id of ['due','active','recent','unknown','unscheduled','early','pending','renewed'])await account(db,id,{deadline:id==='unscheduled'?null:id==='early'?now+1:due,history:id!=='unknown'});
    await run(db,"INSERT INTO orna_admin_grants VALUES ('active','pro',?,?,'fixture')",now-DAY,now+DAY);
    // A stale due timestamp must not erase data in a newer 60-day window.
    await run(db,"INSERT INTO orna_admin_grants VALUES ('recent','plus',?,?,'fixture')",now-10*DAY,now-DAY);
    await run(db,"INSERT INTO orna_paddle_live_checkout(user_id,attempt_id,requested_plan,created_at) VALUES ('pending',?,'pro',?)",crypto.randomUUID(),now);
    const objects=[];
    for(const id of ['due','active','recent','unknown','unscheduled','early','pending','renewed'])for(let i=0;i<(id==='due'?3:1);i++){
      const o=await record(db,id,i);objects.push({id,...o});
      await bucket.put(o.pdf,'0123456789');await bucket.put(o.cover,'abc');
    }
    const before=await usage(db,'due');
    assert.equal(before,39);
    const report=await runRetentionCleanup(db,{now,batchSize:2});
    assert.equal(report.dryRun,true);
    assert.equal(report.accounts,2);
    assert.equal(report.libraryRows,3);
    assert.equal(report.progressRows,3);
    assert.equal(report.bytes,39);
    assert.equal(await count(db,'orna_library','due'),3);
    assert.equal(await usage(db,'due'),before);
    // Upgrade after selection, before the mutation. No deadline update is
    // simulated, so the transactional entitlement guard must save the data.
    await run(db,"INSERT INTO orna_admin_grants VALUES ('renewed','pro',?,?,'fixture')",now,now+DAY);
    const raced=await purgeRetentionBatch(db,{user_id:'renewed',records_delete_at:due},now,2);
    assert.equal(raced.libraryRows,0);
    assert.equal(await count(db,'orna_library','renewed'),1);
    const first=await runRetentionCleanup(db,{now,batchSize:2,dryRun:false});
    assert.equal(first.libraryRows,2);
    assert.equal(first.progressRows,2);
    assert.equal(await count(db,'orna_library','due'),1);
    assert.equal(await count(db,'orna_progress','due'),1);
    assert.equal(await count(db,'orna_pdf_storage','due'),1);
    assert.equal(await count(db,'orna_pdf_metadata','due'),1);
    assert.equal(await count(db,'orna_pdf_objects','due'),3,'R2 references survive detachment');
    assert.equal(await usage(db,'due'),13);
    await assert.rejects(collectPdfGarbage(db,{delete:async()=>{throw Error('R2 unavailable');}},null,now));
    assert.equal(await count(db,'orna_pdf_objects','due'),3,'failed R2 delete cannot lose object journal');
    await collectPdfGarbage(db,bucket,null,now);
    await collectCoverGarbage(db,bucket,null,now);
    for(const o of objects){
      const shouldExist=o.id!=='due'||o.k===key(2);
      assert.equal(!!await bucket.head(o.pdf),shouldExist,o.pdf);
      assert.equal(!!await bucket.head(o.cover),shouldExist,o.cover);
    }
    // Restore mid-cleanup, leaving the old date in place to exercise fail-safe.
    await run(db,"INSERT INTO orna_admin_grants VALUES ('due','plus',?,?,'fixture')",now,now+DAY);
    assert.equal((await runRetentionCleanup(db,{now,batchSize:2,dryRun:false})).libraryRows,0);
    assert.equal(await count(db,'orna_library','due'),1);
    assert.equal(await usage(db,'due'),13);
  }finally{await mf.dispose();}
});

// A synchronous SQLite D1-shaped adapter keeps large fixture tests fast
// while running the identical SQL and transaction boundaries.
function localDatabase(){
  const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
  const prepare=text=>{
    const stmt=sql.prepare(text);let params=[];
    const all=()=>({results:stmt.all(...params)});
    const run=()=>({results:stmt.all(...params),meta:{changes:Number(sql.prepare('SELECT changes() AS n').get().n)}});
    return {bind(...args){params=args;return this;},all,first:()=>stmt.get(...params)??null,run};
  };
  return {prepare,async batch(statements){
    sql.exec('BEGIN');try{const result=statements.map(s=>s.run());sql.exec('COMMIT');return result;}
    catch(e){sql.exec('ROLLBACK');throw e;}
  },close:()=>sql.close()};
}
for(const n of [10000,50000])test('bounded retention passes for '+n+' records; retry and completion need no cursor or job',async()=>{
  const db=localDatabase();
  try{
    await migrations(db);
    await account(db,'large');await account(db,'small');await account(db,'later',{deadline:now+1});
    // Use recursive SQL only to seed synthetic data, not in production GC.
    await run(db,`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
      INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at)
      SELECT 'large',printf('%043d',i),'{"kind":"record"}',1,i,'00000000-0000-4000-8000-000000000000',? FROM n`,n,loss);
    await run(db,"UPDATE orna_library_state SET sequence=? WHERE user_id='large'",n);
    await record(db,'small',0);await record(db,'later',0);
    let passes=0,deleted=0;
    while(await count(db,'orna_library','large')){
      const report=await runRetentionCleanup(db,{now,batchSize:80,dryRun:false,accountLimit:2});
      assert.ok(report.libraryRows<=160);assert.ok(report.progressRows<=160);
      assert.ok(report.libraryRows>0);
      deleted+=report.libraryRows;passes++;
      if(passes===1)assert.equal(await count(db,'orna_library','small'),0,'small user is not blocked by large account');
      assert.ok(passes<=Math.ceil(n/80)+1);
    }
    assert.equal(deleted,n+1);
    assert.equal((await db.prepare("SELECT records_delete_at FROM orna_cloud_retention WHERE user_id='large'").first()).records_delete_at,null);
    assert.equal((await runRetentionCleanup(db,{now,dryRun:false})).libraryRows,0);
    assert.equal(await count(db,'orna_library','later'),1);
    assert.equal((await db.prepare("SELECT sequence FROM orna_library_state WHERE user_id='large'").first()).sequence,n,'never reset the durable sequence during GC');
  }finally{db.close();}
});

test('paid cleanup requires known loss, current reconciliation evidence and no pending billing operation',async()=>{
  const db=localDatabase();
  try{
    await migrations(db);
    const paid=async(id,status,{fresh=true,receipt=true,provider='paddle_live',end=loss}={})=>{
      await account(db,id,{history:false,deadline:now});
      await run(db,'INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,?,?,?,?,0,?)',
        id,'pro',status,end-30*DAY,end,fresh?now:loss);
      await run(db,'INSERT INTO orna_payment_identities(user_id,provider,customer_id,subscription_id,generation,pending_event_id) VALUES (?,?,?,?,1,?)',
        id,provider,'ctm_'+id,'sub_'+id,'event_'+id);
      if(receipt)await run(db,'INSERT INTO orna_payment_receipts(provider,event_id,processed_at) VALUES (?,?,?)',provider,'event_'+id,fresh?now:loss);
      await record(db,id,0);
    };
    await paid('terminal','canceled',{fresh:false});
    await paid('failed','past_due');
    await paid('stale','past_due',{fresh:false});
    await paid('active','active');
    await paid('unconfirmed','canceled',{receipt:false});
    await paid('recent','canceled',{end:now-DAY});
    await paid('provider','canceled',{provider:'unknown'});
    await paid('event','canceled');
    await run(db,"INSERT INTO orna_paddle_live_events(event_id,event_type,resource_id,received_at,retry_at) VALUES ('pending','subscription.updated','sub_event',?,?)",now,now);
    await paid('mutation','canceled');
    await run(db,"INSERT INTO orna_paddle_live_mutations(user_id,attempt_id,operation,created_at) VALUES ('mutation',?,'cancel',?)",crypto.randomUUID(),now);
    await paid('checkout','canceled');
    await run(db,"INSERT INTO orna_paddle_live_checkout(user_id,attempt_id,requested_plan,created_at,replaces_subscription_id,bound_customer_id) VALUES ('checkout',?,'pro',?,'sub_checkout','ctm_checkout')",crypto.randomUUID(),now);
    await paid('linked','canceled');
    await run(db,"INSERT INTO orna_paddle_live_checkout(user_id,attempt_id,requested_plan,created_at,transaction_id) VALUES ('linked',?,'pro',?,'txn_linked')",crypto.randomUUID(),loss);
    const report=await runRetentionCleanup(db,{now,accountLimit:32});
    assert.equal(report.accounts,3,'only terminal, recently verified past_due and completed checkout');
    assert.equal(report.libraryRows,3);
    // Deadline changed since selection: do not detach even if the old date was due.
    const raced=await purgeRetentionBatch(db,{user_id:'terminal',records_delete_at:due},now);
    assert.equal(raced.libraryRows,0);
    assert.equal(await count(db,'orna_library','terminal'),1);
    const applied=await runRetentionCleanup(db,{now,dryRun:false,accountLimit:32});
    assert.equal(applied.libraryRows,3);
    for(const id of ['terminal','failed','linked'])assert.equal(await count(db,'orna_library',id),0);
    for(const id of ['stale','active','unconfirmed','recent','provider','event','mutation','checkout'])assert.equal(await count(db,'orna_library',id),1,id);
  }finally{db.close();}
});

test('a failed D1 batch rolls back pointer removal and does not block other accounts; legacy archive remains untouched',async()=>{
  const db=localDatabase();
  try{
    await migrations(db);
    for(const id of ['broken','healthy','legacy']){await account(db,id);await record(db,id,0);}
    await run(db,"INSERT INTO orna_expired_cloud_datasets VALUES ('legacy','old-token',NULL,?,?,13)",loss,loss);
    await run(db,"INSERT INTO orna_expired_cloud_rows VALUES ('legacy','old-token','orna_pdf_objects','retired-key','{}')");
    await run(db,`CREATE TRIGGER fixture_fail BEFORE DELETE ON orna_progress
      WHEN OLD.user_id='broken' BEGIN SELECT RAISE(ABORT,'fixture failure'); END`);
    const first=await runRetentionCleanup(db,{now,dryRun:false});
    assert.equal(first.failedAccounts,1);
    assert.equal(first.libraryRows,2);
    assert.equal(await count(db,'orna_library','broken'),1);
    assert.equal(await count(db,'orna_pdf_storage','broken'),1);
    assert.equal(await usage(db,'broken'),13);
    assert.equal(await count(db,'orna_library','healthy'),0);
    assert.equal(await count(db,'orna_expired_cloud_rows','legacy'),1);
    const dry=await runRetentionCleanup(db,{now});
    assert.equal(dry.accounts,1,'archive-only account does not occupy a live cleanup slot');
    assert.equal(dry.legacyArchiveAccounts,1);
    await run(db,'DROP TRIGGER fixture_fail');
    assert.equal((await runRetentionCleanup(db,{now,dryRun:false})).libraryRows,1);
    assert.equal(await count(db,'orna_library','broken'),0);
    assert.equal(await count(db,'orna_expired_cloud_rows','legacy'),1);
  }finally{db.close();}
});

// Exercise the actual scheduled entrypoint, not just the internal dry-run API.
test('hourly cron defaults to no retention cleanup; opt-in only reports aggregate data',async()=>{
  const db=localDatabase();
  const originalLog=console.log,logs=[];
  try{
    await migrations(db);
    await account(db,'cron-private-user');
    await record(db,'cron-private-user',1);
    console.log=(...args)=>logs.push(args);
    const scheduled=async flag=>{
      const tasks=[];
      await worker.scheduled({scheduledTime:now,cron:'0 * * * *'},
        {AUTH_DB:db,ORNA_CLOUD_ENTITLEMENTS_ENABLED:'true',ORNA_RETENTION_GC_DRY_RUN:flag},
        {waitUntil(task){tasks.push(task);}});
      await Promise.all(tasks);
    };
    await scheduled(undefined);
    assert.equal(logs.filter(args=>args[0]==='cloud_retention_gc_dry_run').length,0);
    await scheduled('true');
    const reports=logs.filter(args=>args[0]==='cloud_retention_gc_dry_run');
    assert.equal(reports.length,1);
    assert.equal(reports[0][1].dryRun,true);
    assert.equal(reports[0][1].accounts,1);
    assert.equal(reports[0][1].libraryRows,1);
    assert.equal(reports[0][1].bytes,13);
    assert.equal(JSON.stringify(reports).includes('cron-private-user'),false);
    for(const table of ['orna_library','orna_progress','orna_pdf_storage','orna_pdf_objects','orna_pdf_metadata','orna_cover_objects'])
      assert.equal(await count(db,table,'cron-private-user'),1,table);
    assert.equal(await usage(db,'cron-private-user'),13);
  }finally{console.log=originalLog;db.close();}
});
