import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {seedDevice} from './device-session-fixture.mjs';
import {beginClear,clearBatch,clearStatus} from '../src/products/orna/cloud-clear.mjs';
import {libraryRequest} from '../src/products/orna/library.mjs';
import {progressRequest} from '../src/products/orna/progress.mjs';
import {setSettings} from '../src/products/orna/settings.mjs';
import {beginExport,exportPage} from '../src/products/orna/cloud-export.mjs';

const secret='test-only-012345678901234567890123456789';
const official='a'.repeat(32);
const session={user:{id:'a',emailVerified:true},session:{id:'web-a'}};
const origin='https://swordlab.dev';
const now=Date.now();
const payload={kind:'category',id:crypto.randomUUID(),name:'Books'};
const change={key:createHash('sha256').update(JSON.stringify(['orna-library-v1','a','category',payload.id])).digest('base64url'),payload,base_revision:0,mutation_id:crypto.randomUUID()};
const page={key:'p'.repeat(43),page:3,base_revision:0,device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()};
const migrationNames=['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0011_orna_pdf_metadata','0012_orna_device_sessions','0013_orna_billing','0014_orna_payment_reconciliation','0017_orna_progress_operation_time','0019_orna_library_field_times','0023_orna_paddle_live_management','0025_orna_admin_grants','0028_orna_pdf_upload_reservations','0029_orna_online_leases','0041_orna_cloud_export','0042_orna_cloud_reset','0043_orna_device_reset_consent'];
async function fixture(fn){
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'reset-sync'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-11-28'}));
  try{
    const db=await mf.getD1Database('AUTH_DB');
    for(const name of migrationNames){
      const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const id of ['a','b']){
      await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,1,1)').bind(id,id,id+'@test.invalid').run();
      await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES (?,'orna_cloud',100)").bind(id).run();
    }
    const deviceA=await seedDevice(db,'a'.repeat(43),official,'a',now+3600000);
    // The second device is offline initially: grant enough capacity in the
    // real lease resolver for the two authenticated sessions to coexist.
    await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES ('a','pro','active',?,?,0,?)").bind(now-1000,now+3600000,now).run();
    const deviceB=await seedDevice(db,'c'.repeat(43),official,'a',now+3600000);
    await seedDevice(db,'b'.repeat(43),official,'b',now+3600000);
    const bucket=await mf.getR2Bucket('ORNA_STORAGE');
    const env={AUTH_DB:db,ORNA_STORAGE:bucket,ORNA_CRX_EXTENSION_ID:official,BETTER_AUTH_SECRET:secret,ORNA_R2_ACCOUNT_ID:'a'.repeat(32),ORNA_R2_ACCESS_KEY_ID:'b'.repeat(32),ORNA_R2_SECRET_ACCESS_KEY:'c'.repeat(64)};
    const raw=(path,method='GET',body,token='a',version=undefined,headers={})=>worker.fetch(new Request(path.startsWith('https://')?path:origin+'/api/orna/v1/'+path,{method,headers:{...(token?{authorization:'Bearer '+token.repeat(43)}:{}),'content-type':'application/json',...(version===undefined?{}:{'X-Orna-Reset-Version':String(version)}),...headers},body}),env,{});
    const req=(path,body,token='a',version=undefined)=>raw(path,body===undefined?'GET':'POST',body===undefined?undefined:JSON.stringify(body),token,version);
    const start=async()=>{const status=await clearStatus(db,session);return beginClear(db,secret,session,{reset_version:status.reset_version,settings_updated_at:status.settings_updated_at},now);};
    const finish=async op=>{let state;do{state=await clearBatch(db,secret,session,op.token,now);}while(state.clearing);};
    await fn({db,req,raw,env,bucket,start,finish,deviceA,deviceB});
  }finally{await mf.dispose();}
}
const expectCode=async(response,status,code)=>{assert.equal(response.status,status,await response.clone().text());if(code)assert.equal((await response.json()).error,code);};
const enable=async(db)=>{
  const {updated_at}=await db.prepare("SELECT updated_at FROM orna_settings WHERE user_id='a'").first();
  return setSettings(db,'a',{sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:false,expected_updated_at:updated_at},now+1,false);
};

test('legacy sync is unchanged until explicit reset; current version and explicit device consent gate catalog/progress',()=>fixture(async({db,req,start,finish,deviceA,deviceB})=>{
  await expectCode(await req('library/consent',{version:1}),200);
  await expectCode(await req('library/push',{changes:[change]}),200);
  await expectCode(await req('progress/push',{changes:[page]}),200);
  const before=await (await req('settings')).json();
  const download=await beginExport(db,secret,session,now);
  const op=await start();
  assert.equal(op.reset_version,1);
  const clearing=await (await req('settings')).json();
  assert.equal(clearing.reset_version,1);assert.equal(clearing.clearing,true);
  assert.equal(clearing.sync_mode,'off');
  assert.equal(clearing.device_consent_required,true);
  await expectCode(await req('reset/consent',{reset_version:1,confirm:true},'a',1),409);
  await expectCode(await req('library/list',{after:0},'a',0),409,'cloud_reset_required');
  await expectCode(await req('progress/push',{changes:[page]},'a',1),409,'cloud_reset_required');
  await assert.rejects(exportPage(db,secret,session,download.next,now),/export_changed|clear_in_progress/);
  await assert.rejects(beginExport(db,secret,session,now),/clear_in_progress/);
  await finish(op);
  assert.equal(await setSettings(db,'a',{sync_mode:'orna_cloud'},now+1,false),null,'legacy blind web enable');
  assert.equal(await setSettings(db,'a',{sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:false,expected_updated_at:before.updated_at},now+1,false),null);
  assert.ok(await enable(db));
  for(const version of [undefined,0,1,2]){
    await expectCode(await req('library/consent',{version:1},'a',version),409,'cloud_reset_required');
    await expectCode(await req('progress/pull',{keys:[page.key]},'a',version),409,'cloud_reset_required');
  }
  await expectCode(await req('reset/consent',{reset_version:1,confirm:false},'a',1),400);
  await expectCode(await req('reset/consent',{reset_version:1,confirm:true,device_id:deviceB},'a',1),400);
  await expectCode(await req('reset/consent',{reset_version:1,confirm:true},'b',1),409);
  await expectCode(await req('reset/consent',{reset_version:1,confirm:true},'a',1),200);
  assert.equal((await (await req('settings')).json()).device_consent_required,false);
  assert.equal((await (await req('settings',undefined,'c')).json()).device_consent_required,true);
  await expectCode(await req('library/consent',{version:1},'a',1),200);
  await expectCode(await req('library/push',{changes:[change]},'a',1),200);
  await expectCode(await req('progress/push',{changes:[page]},'a',1),200);
  await expectCode(await req('library/list',{after:0},'c',1),409,'cloud_reset_required');
  await expectCode(await req('progress/push',{changes:[page]},'a',0),409,'cloud_reset_required');
  assert.equal((await db.prepare('SELECT cloud_reset_version FROM orna_device_session WHERE id=?').bind(deviceA).first()).cloud_reset_version,1);
  assert.equal((await db.prepare('SELECT cloud_reset_version FROM orna_device_session WHERE id=?').bind(deviceB).first()).cloud_reset_version,0);
  await expectCode(await req('library/consent',{version:1},'b'),200);
  await expectCode(await req('library/list',{after:0},'b'),200);
  await expectCode(await req('library/list',{after:0},'a','01'),400);
  const second=await start();await finish(second);assert.ok(await enable(db));
  await expectCode(await req('library/consent',{version:1},'a',1),409,'cloud_reset_required');
  await expectCode(await req('reset/consent',{reset_version:1,confirm:true},'a',1),409);
}));

test('fence is in the same D1 transaction, not merely an earlier route check',()=>fixture(async({db,req,start,finish,deviceA})=>{
  const old={version:0,deviceId:deviceA};
  await expectCode(await req('library/consent',{version:1}),200);
  const op=await start();await finish(op);assert.ok(await enable(db));
  await expectCode(await req('reset/consent',{reset_version:1,confirm:true},'a',1),200);
  await expectCode(await req('library/consent',{version:1},'a',1),200);
  // Simulate a request which passed authentication before clear began and
  // did not reach its D1 mutation until after re-enable.
  await expectCode(await libraryRequest(db,'a','push',{changes:[change]},now,false,old),409,'cloud_reset_required');
  await expectCode(await progressRequest(db,'a','push',{changes:[page]},now,false,old),409,'cloud_reset_required');
  const count=async table=>(await db.prepare('SELECT COUNT(*) n FROM '+table+" WHERE user_id='a'").first()).n;
  assert.equal(await count('orna_library'),0);assert.equal(await count('orna_progress'),0);
  const current={version:1,deviceId:deviceA};
  await expectCode(await libraryRequest(db,'a','push',{changes:[change]},now,false,current),200);
  await expectCode(await progressRequest(db,'a','push',{changes:[page]},now,false,current),200);
  assert.equal(await count('orna_library'),1);assert.equal(await count('orna_progress'),1);
  // Revocation of the authenticated device also closes its cloud authority.
  await db.prepare('DELETE FROM orna_device_session WHERE id=?').bind(deviceA).run();
  await expectCode(await progressRequest(db,'a','pull',{keys:[page.key]},now,false,current),409,'cloud_reset_required');
}));

test('old PDF tickets, upload sessions, cover writes and asynchronous publications cannot cross a reset',()=>fixture(async({db,req,raw,env,bucket,start,finish,deviceA})=>{
  const {metadataRequest}=await import('../src/products/orna/pdf-metadata.mjs');
  const {pdfRequest,onPdfLibraryMutation}=await import('../src/products/orna/pdf-storage.mjs');
  const pdfPayload=url=>({kind:'record',source:'online_pdf',url,local_id:null,content_hash:null,title:'Book',category_id:null,reading_status:'reading',created_at:100});
  const make=url=>{const payload=pdfPayload(url);return {payload,key:createHash('sha256').update(JSON.stringify(['orna-library-v1','a',payload.source,payload.url])).digest('base64url'),base_revision:0,mutation_id:crypto.randomUUID()};};
  const saved=make('https://example.test/saved.pdf'),pending=make('https://example.test/pending.pdf');
  const path='pdf/'+saved.key,pendingPath='pdf/'+pending.key,meta='pdf-metadata/'+saved.key;
  const pdf='%PDF-1.7\nfixture\n%%EOF',cover=Buffer.from([255,216,255,224,0,4,255,217]).toString('base64');
  const old={version:0,deviceId:deviceA},current={version:1,deviceId:deviceA};
  await db.prepare("UPDATE orna_settings SET store_online_pdfs=1 WHERE user_id='a'").run();
  await expectCode(await req('library/consent',{version:1}),200);
  await expectCode(await req('library/push',{changes:[saved,pending]}),200);
  await expectCode(await raw(path,'PUT',pdf,'a',undefined,{'content-type':'application/pdf'}),200);
  await expectCode(await req(meta,{page_count:7,cover}),200);
  const ticket=await (await req(path+'/open',{})).json();assert.ok(ticket.url);
  const upload=await (await req(pendingPath+'/upload-start',{})).json();assert.ok(upload.session);
  await expectCode(await req(pendingPath+'/upload-part',{session:upload.session,partNumber:1,size:pdf.length}),200);
  const op=await start();
  await expectCode(await raw(ticket.url,'GET',undefined,null),409,'cloud_reset_required');
  await expectCode(await req(meta,{page_count:8},'a',1),409,'cloud_reset_required');
  await finish(op);
  const closed=await db.prepare("SELECT upload_closed FROM orna_pdf_objects WHERE user_id='a' AND committed=0").first();
  assert.equal(closed.upload_closed,1);
  assert.ok(await enable(db));
  await db.prepare("UPDATE orna_settings SET store_online_pdfs=1 WHERE user_id='a'").run();
  await expectCode(await req('reset/consent',{reset_version:1,confirm:true},'a',1),200);
  await expectCode(await req('library/consent',{version:1},'a',1),200);
  // Recreate with the SAME mutation ids to test the reset fence independent
  // of catalog revision and generation checks.
  await expectCode(await req('library/push',{changes:[saved,pending]},'a',1),200);
  await expectCode(await raw(path,'PUT',pdf,'a',1,{'content-type':'application/pdf'}),200);
  const newTicket=await (await req(path+'/open',{},'a',1)).json();
  assert.equal(await (await raw(newTicket.url,'GET',undefined,null)).text(),pdf);
  await expectCode(await raw(ticket.url,'GET',undefined,null),409,'cloud_reset_required');
  await expectCode(await req(path+'/open-direct',{},'a'),409,'cloud_reset_required');
  await expectCode(await req(meta+'/cover',undefined,'c',1),409,'cloud_reset_required');
  await expectCode(await req(pendingPath+'/upload-part',{session:upload.session,partNumber:1,size:pdf.length},'a',1),403,'invalid_upload_session');
  const oldRequest=new Request(origin+'/api/orna/v1/'+meta,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({page_count:99,cover})});
  await expectCode(await metadataRequest(env,oldRequest,{id:'a'},saved.key,undefined,old),409,'cloud_reset_required');
  await expectCode(await pdfRequest(env,new Request(origin+'/api/orna/v1/'+pendingPath,{method:'PUT',body:pdf}),pending.key,undefined,{id:'a'},'a'.repeat(43),old),409,'cloud_reset_required');
  await expectCode(await req(meta,{page_count:8,cover},'a',1),200);
  assert.equal((await db.prepare("SELECT page_count FROM orna_pdf_metadata WHERE user_id='a' AND record_key=?").bind(saved.key).first()).page_count,8);
  // Old asynchronous library follow-up cannot mutate newly restored pointers.
  const pointer=await db.prepare("SELECT object_key FROM orna_pdf_storage WHERE user_id='a' AND record_key=?").bind(saved.key).first();
  await onPdfLibraryMutation(db,bucket,'a',[{key:saved.key,status:'applied',record:{payload:saved.payload}}],false,old);
  assert.deepEqual(await db.prepare("SELECT object_key FROM orna_pdf_storage WHERE user_id='a' AND record_key=?").bind(saved.key).first(),pointer);
  await expectCode(await req(pendingPath+'/upload-start',{},'a',1),200);
}));

test('in-flight R2 publications lose authority even when the same record is recreated before the write completes',()=>fixture(async({db,req,env,bucket,start,finish,deviceA})=>{
  const {metadataRequest}=await import('../src/products/orna/pdf-metadata.mjs');
  const {pdfRequest}=await import('../src/products/orna/pdf-storage.mjs');
  const payload={kind:'record',source:'online_pdf',url:'https://example.test/racing.pdf',local_id:null,content_hash:null,title:'Race',category_id:null,reading_status:'reading',created_at:100};
  const key=createHash('sha256').update(JSON.stringify(['orna-library-v1','a',payload.source,payload.url])).digest('base64url');
  const change={payload,key,base_revision:0,mutation_id:crypto.randomUUID()};
  const pdf='%PDF-1.7\nfixture\n%%EOF',cover=Buffer.from([255,216,255,224,0,4,255,217]).toString('base64');
  const setup=async(version)=>{
    await db.prepare("UPDATE orna_settings SET store_online_pdfs=1 WHERE user_id='a'").run();
    if(version)await expectCode(await req('reset/consent',{reset_version:version,confirm:true},'a',version),200);
    await expectCode(await req('library/consent',{version:1},'a',version),200);
    await expectCode(await req('library/push',{changes:[change]},'a',version),200);
  };
  await setup(0);
  for(const [kind,version] of [['cover',0],['pdf',1]]){
    let candidate=null;
    const racingBucket={
      async put(object,...args){
        candidate=object;
        const op=await start();await finish(op);assert.ok(await enable(db));await setup(version+1);
        return bucket.put(object,...args);
      },
      get:(...args)=>bucket.get(...args),
      head:(...args)=>bucket.head(...args),
      delete:(...args)=>bucket.delete(...args)
    };
    const racingEnv={...env,ORNA_STORAGE:racingBucket},context={version,deviceId:deviceA};
    const result=kind==='cover'?
      await metadataRequest(racingEnv,new Request(origin+'/api/orna/v1/pdf-metadata/'+key,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({page_count:10,cover})}),{id:'a'},key,undefined,context):
      await pdfRequest(racingEnv,new Request(origin+'/api/orna/v1/pdf/'+key,{method:'PUT',headers:{'content-type':'application/pdf'},body:pdf}),key,undefined,{id:'a'},'a'.repeat(43),context);
    assert.equal(result.status,409,await result.clone().text());
    assert.ok(candidate,'the old request reached R2, not merely the route guard');
    assert.equal(await bucket.head(candidate),null);
    for(const table of ['orna_pdf_metadata','orna_pdf_storage'])assert.equal((await db.prepare('SELECT COUNT(*) n FROM '+table+" WHERE user_id='a'").first()).n,0);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM orna_library WHERE user_id='a'").first()).n,1);
  }
}));
