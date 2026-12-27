import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {createAuth} from '../src/shared/auth/auth.mjs';

test('cloud clear requires verified web session, current password and explicit confirmation; retries preserve ordinary sync',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'cloud-export-test'},compatibilityDate:'2026-11-28'}));
 try{
  const db=await mf.getD1Database('AUTH_DB');
  for(const file of ['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0045_orna_pdf_provider_settings','0011_orna_pdf_metadata','0012_orna_device_sessions','0013_orna_billing','0014_orna_payment_reconciliation','0017_orna_progress_operation_time','0019_orna_library_field_times','0023_orna_paddle_live_management','0025_orna_admin_grants','0028_orna_pdf_upload_reservations','0029_orna_online_leases','0041_orna_cloud_export','0042_orna_cloud_reset','0043_orna_reader_preference','0050_orna_reading_activity','0052_orna_account_reading_reset']){
   const sql=(await readFile(new URL('../migrations/auth/'+file+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const origin='https://swordlab.dev',env={AUTH_DB:db,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),EMAIL:{send:async()=>{}},ORNA_ADMISSION_MODE:'waitlist',ORNA_CRX_EXTENSION_ID:'a'.repeat(32)};
  const ctx={waitUntil:()=>{}},password='test-export-password-123';
  const headers={origin,'content-type':'application/json','cf-connecting-ip':'198.51.100.10'};
  const req=(path,body,extra={})=>worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{...headers,...extra},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
  async function login(name,ip){
   const email=name+'@example.test',extra={'cf-connecting-ip':ip};
   const signup=await createAuth(env,origin,ctx).handler(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers:{...headers,...extra},body:JSON.stringify({name,email,password})}));assert.equal(signup.status,200,await signup.clone().text());
   await db.prepare('UPDATE user SET emailVerified=1 WHERE email=?').bind(email).run();
   const response=await req('/api/auth/sign-in/email',{email,password},extra);assert.equal(response.status,200,await response.clone().text());
   const cookie=response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
   const {user}=await (await req('/api/auth/get-session',undefined,{cookie,...extra})).json();return {cookie,id:user.id,...extra};
  }
  const a=await login('reader-a','198.51.100.11'),b=await login('reader-b','198.51.100.12');
  const clear='/api/products/orna/data/v1/clear',batch=clear+'/batch',exp='/api/products/orna/data/v1/export';
  const get=(path,body,who=a,extra={})=>req(path,body,{cookie:who.cookie,'cf-connecting-ip':who['cf-connecting-ip'],...extra});
  const check=async(response,status)=>{assert.equal(response.status,status,await response.clone().text());return response.json();};
  await check(await req(clear,undefined),401);
  for(const who of [a,b]){
    await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES (?,'orna_cloud',100)").bind(who.id).run();
    await db.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at,sequence) VALUES (?,1,1,500)').bind(who.id).run();
    await db.prepare('INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at) VALUES (?,?,17,1,?,?,1)').bind(who.id,'p'.repeat(43),'d'.repeat(36),'m'.repeat(36)).run();
  }
  for(let i=1;i<=101;i++)await db.prepare('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES (?,?,NULL,1,?,?,1)').bind(a.id,String(i).padStart(43,'0'),i,'m'.repeat(36)).run();
  const before=await check(await get(clear,undefined),200);
  assert.deepEqual(before.remaining,{catalog:101,progress:1,uploads:0,activity:0});
  assert.equal(before.scope,'all_reading_data');
  assert.equal(before.user_id,a.id);
  const input={expected_user_id:before.user_id,scope:before.scope,expected_clearing:before.clearing,password,confirm:true,reset_version:before.reset_version,settings_updated_at:before.settings_updated_at};
  await check(await get(clear,{...input,scope:undefined,expected_clearing:undefined}),400);
  await check(await get(clear,{...input,expected_clearing:undefined}),400);
  await check(await get(clear,{...input,expected_user_id:undefined}),400);
  // Both accounts share the same password, settings version and reset count.
  assert.equal((await check(await get(clear,input,b),409)).error,'clear_changed');
  assert.equal((await check(await get(clear,undefined,b),200)).reset_version,0);
  await check(await get(clear,input,a,{origin:'https://evil.test'}),403);
  await check(await get(clear,{...input,user_id:b.id}),400);
  await check(await get(clear,{...input,confirm:false}),400);
  await check(await get(clear,{...input,password:'wrong'}),403);
  const old=await check(await get(exp,{password}),200);
  const started=await check(await get(clear,input),200);
  assert.equal(started.user_id,a.id);assert.ok(started.clearing);assert.ok(started.token);
  await check(await get(exp+'/page',{cursor:old.next}),409);
  await check(await get(exp,{password}),409);
  await check(await get(batch,{token:started.token},b),403);
  await check(await get(batch,{token:started.token+'x'}),403);
  const partial=await check(await get(batch,{token:started.token}),200);
  assert.equal(partial.user_id,a.id);assert.equal(partial.remaining.catalog,1);
  assert.equal((await check(await get(clear,undefined),200)).clearing,true);
  assert.equal((await db.prepare("SELECT sync_mode FROM orna_settings WHERE user_id=?").bind(a.id).first()).sync_mode,'orna_cloud');
  const {setSettings}=await import('../src/products/orna/settings.mjs');
  const now=Date.now();
  await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'pro','active',?,?,0,?)").bind(a.id,now-1000,now+3600000,now).run();
  await assert.rejects(setSettings(db,a.id,{sync_mode:'orna_cloud'},Date.now()),/clear_in_progress/);
  delete env.ORNA_ADMISSION_MODE;
  await seedDevice(db,'a'.repeat(43),env.ORNA_CRX_EXTENSION_ID,a.id,Date.now()+3600000);
  const plugin=(path,body,version='1')=>req('/api/orna/v1/'+path,body,{authorization:'Bearer '+'a'.repeat(43),...(version===null?{}:{'X-Orna-Reset-Version':version})});
  const reset=(await check(await plugin('settings'),200)).reading_reset;
  assert.equal(reset.version,1);assert.equal(reset.clearing,true);assert.ok(Number.isSafeInteger(reset.cleared_at));
  for(const op of ['library/list','library/push','progress/pull','progress/push','reading-activity/sync']){
    assert.equal((await check(await plugin(op,{}),409)).error,'clear_in_progress');
  }
  const done=await check(await get(batch,{token:started.token}),200);
  assert.equal(done.clearing,false);assert.deepEqual(done.remaining,{catalog:0,progress:0,uploads:0,activity:0});
  assert.equal((await db.prepare('SELECT sequence FROM orna_library_state WHERE user_id=?').bind(a.id).first()).sequence,500);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM orna_progress WHERE user_id=?').bind(b.id).first()).n,1);
  const after=await check(await plugin('settings'),200);
  assert.deepEqual(after.reading_reset,{...reset,clearing:false});
  assert.equal(after.sync_mode,'orna_cloud');
  for(const path of ['library/consent','library/push','progress/push','pdf-metadata/'+('p'.repeat(43)),'pdf/'+('p'.repeat(43))+'/upload-start','pdf/'+('p'.repeat(43))+'/external-upload-start','reading-activity/sync']){
    for(const version of path==='library/push'?[null,'0','2','01']:[null]){
      assert.equal((await check(await plugin(path,{},version),409)).error,'reading_reset_required',path);
    }
  }
  const activityPath='reading-activity/sync',date='2026-12-19';
  await check(await req('/api/orna/v1/'+activityPath,{date}),401);
  const activity=await check(await plugin(activityPath,{date}),200);
  assert.equal(activity.reset_version,1);assert.deepEqual(activity.summaries,[]);
  const change={date,reset_version:1,mutation_id:crypto.randomUUID(),deltas:[{date,seconds:30}]};
  const firstActivity=await check(await plugin(activityPath,change),200);
  assert.deepEqual(firstActivity.summaries.find(row=>row.period==='ALL'),{period:'ALL',read_seconds:30,active_days:1});
  assert.deepEqual(await check(await plugin(activityPath,change),200),firstActivity);
  const other=await check(await plugin(activityPath,{...change,mutation_id:crypto.randomUUID()}),200);
  assert.deepEqual(other.summaries.find(row=>row.period==='ALL'),{period:'ALL',read_seconds:60,active_days:1});
  await check(await plugin(activityPath,{...change,reset_version:0}),409);
  // Free without a settings row can use Reading Activity; ordinary Cloud Sync is unaffected.
  await db.prepare('DELETE FROM orna_settings WHERE user_id=?').bind(b.id).run();
  await seedDevice(db,'b'.repeat(43),env.ORNA_CRX_EXTENSION_ID,b.id,Date.now()+3600000);
  const freeActivity=(body)=>req('/api/orna/v1/'+activityPath,body,{authorization:'Bearer '+'b'.repeat(43)});
  assert.deepEqual((await check(await freeActivity({date}),200)).summaries,[]);
  const freeChange={...change,reset_version:0,mutation_id:crypto.randomUUID()};
  assert.deepEqual((await check(await freeActivity(freeChange),200)).summaries.find(row=>row.period==='ALL'),{period:'ALL',read_seconds:30,active_days:1});
  const freeSettings=()=>req('/api/orna/v1/settings',undefined,{authorization:'Bearer '+'b'.repeat(43)});
  await db.prepare("INSERT INTO orna_cloud_reset(user_id,reset_version,clearing) VALUES (?,5,0)").bind(b.id).run();
  assert.equal((await check(await freeSettings(),200)).reading_reset,undefined);
  assert.equal((await check(await freeActivity({date}),200)).reset_version,5);
  const freeClear=await check(await get(clear,{...input,expected_user_id:b.id,reset_version:5,settings_updated_at:null},b),200);
  await check(await get(batch,{token:freeClear.token},b),200);
  const freeReset=(await check(await freeSettings(),200)).reading_reset;
  assert.equal(freeReset.version,6);assert.equal(freeReset.clearing,false);

  assert.equal((await check(await plugin('library/list',{after:500}),200)).next_cursor,500);
  const payload={kind:'category',id:crypto.randomUUID(),name:'Re-uploaded'};
  const {createHash}=await import('node:crypto');
  const key=createHash('sha256').update(JSON.stringify(['orna-library-v1',a.id,'category',payload.id])).digest('base64url');
  const pushed=await check(await plugin('library/push',{changes:[{key,payload,base_revision:0,mutation_id:crypto.randomUUID()}]}),200);
  assert.equal(pushed.results[0].status,'applied');
  assert.equal((await check(await plugin('library/list',{after:500}),200)).records.length,1);
  await check(await get(batch,{token:started.token}),200);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM orna_library WHERE user_id=?').bind(a.id).first()).n,1);
  const book={kind:'record',source:'web',url:'https://example.test/read',title:'Read',category_id:null,
    created_at:100,local_id:null,content_hash:null,reading_status:'reading'};
  const bookKey=createHash('sha256').update(JSON.stringify(['orna-library-v1',a.id,book.source,book.url])).digest('base64url');
  const enroll=async (version,fields={})=>(await check(await plugin('library/push',{changes:[{
    key:bookKey,payload:book,base_revision:0,mutation_id:crypto.randomUUID(),...fields
  }]},version),200)).results[0];
  assert.equal((await enroll('1',{last_read_at:200})).record.last_read_at,200);
  const {beginExport,exportPage}=await import('../src/products/orna/cloud-export.mjs');
  const owner={user:{id:a.id,emailVerified:true},session:{id:'current'}};
  const {next}=await beginExport(db,env.BETTER_AUTH_SECRET,owner);
  const catalog=await exportPage(db,env.BETTER_AUTH_SECRET,owner,next);
  assert.deepEqual(catalog.items.find(item=>item.key===bookKey).payload,book);
  assert.doesNotMatch(JSON.stringify(catalog),/field_times|submitted_read_at/);
  // Simulate a slow client. Admission and header validation pass at v1,
  // but a second clear finishes while the worker is reading the body.
  const progress={changes:[{key,page:1,base_revision:0,device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()}]};
  const body=new ReadableStream({async pull(controller){
    const second=await check(await get(clear,{...input,reset_version:1}),200);
    assert.equal((await check(await get(batch,{token:second.token}),200)).clearing,false);
    controller.enqueue(new TextEncoder().encode(JSON.stringify(progress)));
    controller.close();
  }},{highWaterMark:0});
  const delayed=await worker.fetch(new Request(origin+'/api/orna/v1/progress/push',{method:'POST',duplex:'half',body,
    headers:{...headers,authorization:'Bearer '+'a'.repeat(43),'X-Orna-Reset-Version':'1'}}),env,ctx);
  assert.equal((await check(delayed,409)).error,'reading_reset_required');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM orna_progress WHERE user_id=?').bind(a.id).first()).n,0);
  const fresh=await check(await plugin('progress/push',progress,'2'),200);
  assert.equal(fresh.results[0].status,'applied');
  const readded=await enroll('2');
  assert.equal(readded.status,'applied');
  assert.equal('last_read_at' in readded.record,false);
 }finally{await mf.dispose();}
});
