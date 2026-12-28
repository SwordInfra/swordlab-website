import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {setAccountGrant} from '../src/products/orna/billing.mjs';
const LEGACY_RETENTION_MS=60*86400000;
import {digest} from '../src/shared/auth/extension.mjs';

for(const source of ['online_pdf','local_pdf'])test('private '+source+' archive: consent, ownership, original bytes, rename, range, delete',async()=>{
  const local=source==='local_pdf',flag=local?'sync_local_pdfs':'store_online_pdfs',otherFlag=local?'store_online_pdfs':'sync_local_pdfs';
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
    for(const name of ['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0043_orna_reader_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0045_orna_pdf_provider_settings','0011_orna_pdf_metadata','0012_orna_device_sessions','0013_orna_billing','0014_orna_payment_reconciliation','0017_orna_progress_operation_time','0019_orna_library_field_times','0021_orna_cloud_retention','0034_orna_cloud_datasets','0035_orna_retention_deadline','0023_orna_paddle_live_management','0025_orna_admin_grants','0028_orna_pdf_upload_reservations','0029_orna_online_leases','0042_orna_cloud_reset','0052_orna_account_reading_reset']){
      const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),ORNA_STORAGE:bucket,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),ORNA_R2_ACCOUNT_ID:'a'.repeat(32),ORNA_R2_ACCESS_KEY_ID:'b'.repeat(32),ORNA_R2_SECRET_ACCESS_KEY:'c'.repeat(64)};
    const now=Date.now(),expires=new Date(now+3600000).toISOString();
    for(const user of ['a','b']){
      await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
      await db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
      await seedDevice(db,user.repeat(43),'a'.repeat(32),user,now+3600000);
      await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'pro','active',?,?,0,?)").bind(user,now-1000,now+3600000,now).run();
      await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,${flag}) VALUES (?,'orna_cloud',?,1)`).bind(user,now).run();
    }
    const p={kind:'record',source,url:local?'file:///private/example.pdf':'https://example.test/a.pdf',local_id:local?crypto.randomUUID():null,content_hash:null,title:'我的 PDF',category_id:null,reading_status:'reading',created_at:100};
    const key=createHash('sha256').update(JSON.stringify(['orna-library-v1','a',p.source,local?p.local_id:p.url])).digest('base64url');
    const request=(path,method='GET',body,who='a',headers={})=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/'+path,{method,headers:{...(who?{authorization:'Bearer '+who.repeat(43)}:{}),...headers},body}),env,{});
    const lib=(op,body)=>request('library/'+op,'POST',JSON.stringify(body),'a',{'content-type':'application/json'});
    const mutation=(payload,base_revision)=>({key,payload,base_revision,mutation_id:crypto.randomUUID()});
    const path='pdf/'+key, pdf='%PDF-1.7\nexample\n%%EOF';
    const put=(bytes,who='a')=>request(path,'PUT',bytes,who,{'content-type':'application/pdf'});
    assert.equal((await put(pdf)).status,403);
    assert.equal((await lib('consent',{version:1})).status,200);
    assert.equal((await lib('push',{changes:[mutation(p,0)]})).status,200);
    assert.equal((await put(pdf,'b')).status,403);
    assert.equal((await put('not PDF')).status,400);
    assert.deepEqual(await (await request(path)).json(),{status:'missing'});
    // A non-R2 preference cannot fall back to R2 for a missing PDF.
    await db.prepare("UPDATE orna_settings SET pdf_storage_provider='dropbox' WHERE user_id='a'").run();
    const unavailable=await request(path+'/upload-start','POST','{}','a',{'content-type':'application/json'});
    assert.equal(unavailable.status,409);
    assert.equal((await unavailable.json()).error,'pdf_provider_unavailable');
    const external=await request(path+'/external-upload-start','POST',JSON.stringify({upload_id:crypto.randomUUID(),size_bytes:pdf.length,sha256:'a'.repeat(64)}),'a',{'content-type':'application/json'});
    assert.equal(external.status,409);
    assert.equal((await external.json()).error,'pdf_provider_unavailable');

    assert.equal((await put(pdf)).status,409);
    assert.equal((await bucket.list({prefix:'a/'})).objects.length,0);
    await db.prepare("UPDATE orna_settings SET pdf_storage_provider='orna_cloud' WHERE user_id='a'").run();

    await db.prepare(`UPDATE orna_settings SET ${flag}=0 WHERE user_id='a'`).run();
    const meta=(body,who='a')=>request('pdf-metadata/'+key,'POST',JSON.stringify(body),who,{'content-type':'application/json'});
    const jpeg=Buffer.from([255,216,255,224,0,4,255,217]);
    assert.equal((await meta({page_count:123,cover:jpeg.toString('base64')},'b')).status,403);
    assert.equal((await meta({page_count:-1})).status,400);
    assert.equal((await meta({page_count:123,cover:jpeg.toString('base64')})).status,200);
    const listed=await (await lib('list',{after:0})).json();
    const m=listed.records.find(r=>r.key===key).pdf_metadata;
    assert.equal(m.page_count,123);assert.ok(m.cover_id);
    assert.equal(listed.records.find(r=>r.key===key).revision,1);
    const coverPath='pdf-metadata/'+key+'/cover';
    assert.equal((await request(coverPath,'GET',undefined,'b')).status,403);
    assert.deepEqual(Buffer.from(await (await request(coverPath)).arrayBuffer()),jpeg);
    assert.equal((await meta({page_count:123})).status,200);
    assert.equal((await db.prepare('SELECT orna_storage_bytes AS n FROM user WHERE id=?').bind('a').first()).n,jpeg.length);
    assert.equal((await bucket.list({prefix:'covers/a/'})).objects.length,1);
    assert.equal((await (await lib('list',{after:listed.next_cursor})).json()).records.length,0);
    // Metadata is removed with the record or disable; test the body archive
    // separately without counting the metadata JPEG in the existing fixture.
    await db.prepare('DELETE FROM orna_pdf_metadata WHERE user_id=? AND record_key=?').bind('a',key).run();
    await (await import('../src/products/orna/pdf-metadata.mjs')).collectCoverGarbage(db,bucket,'a');
    await db.prepare(`UPDATE orna_settings SET ${flag}=1 WHERE user_id='a'`).run();
    const control=(op,body={},who='a')=>request(path+'/'+op,'POST',JSON.stringify(body),who,{'content-type':'application/json'});
    assert.equal((await control('upload-start',{},'b')).status,403);
    const start=await control('upload-start');
    assert.equal(start.status,200);
    const {partSize,maxBytes}=await start.clone().json();
    let {session}=await start.json();
    assert.equal(partSize,8*1024*1024);assert.equal(maxBytes,1024**3);
    assert.equal((await control('upload-part',{session,partNumber:129,size:1})).status,400);
    assert.equal((await control('upload-part',{session,partNumber:128,size:partSize})).status,200);
    // The production upload manifest must match the completed parts. Abort the
    // boundary-check upload and use a fresh session for the one-part PDF.
    await control('upload-abort',{session});
    session=(await (await control('upload-start')).json()).session;
    assert.equal((await control('upload-complete',{session,parts:[],size:1024**3+1})).status,400);
    assert.equal((await control('upload-part',{session,partNumber:1,size:partSize+1})).status,400);
    assert.equal((await control('upload-part',{session,partNumber:1,size:pdf.length},'b')).status,403);
    assert.equal((await control('upload-complete',{session,parts:[],size:pdf.length},'b')).status,403);
    assert.equal((await control('upload-abort',{session},'b')).status,403);
    // Ordinary catalog changes must not invalidate an upload.
    assert.equal((await lib('push',{changes:[mutation({...p,reading_status:'finished'},1)]})).status,200);
    const signed=await control('upload-part',{session,partNumber:1,size:pdf.length});
    assert.equal(signed.status,200);
    const {url:direct}=await signed.json(),target=new URL(direct);
    assert.equal(target.hostname,'a'.repeat(32)+'.r2.cloudflarestorage.com');
    assert.ok(target.searchParams.get('X-Amz-Signature'));
    assert.ok(target.searchParams.get('X-Amz-SignedHeaders').split(';').includes('content-length'));
    const objectKey=decodeURIComponent(target.pathname.slice('/orna-storage/'.length));
    const upload=bucket.resumeMultipartUpload(objectKey,target.searchParams.get('uploadId'));
    const part=await upload.uploadPart(1,pdf);
    assert.equal((await lib('push',{changes:[mutation({...p,reading_status:'reading'},2)]})).status,200);
    const completed=await control('upload-complete',{session,parts:[part],size:pdf.length});assert.equal(completed.status,200,JSON.stringify({part,result:await completed.text()}));
    assert.deepEqual(await (await request(path)).json(),{status:'stored'});
    const usage=()=>db.prepare('SELECT orna_storage_bytes AS storage_bytes FROM user WHERE id=?').bind('a').first();
    assert.deepEqual(await usage(),{storage_bytes:Buffer.byteLength(pdf)});
    assert.equal((await control('upload-abort',{session})).status,200);
    assert.equal(await (await request(path+'/content')).text(),pdf);
    // Changing the default never relocates an existing R2 PDF.
    await db.prepare("UPDATE orna_settings SET pdf_storage_provider='google_drive' WHERE user_id='a'").run();
    assert.equal(await (await request(path+'/content')).text(),pdf);
    assert.deepEqual(await (await request(path)).json(),{status:'stored'});
    assert.equal((await db.prepare("SELECT provider FROM orna_pdf_locations WHERE user_id='a' AND record_key=?").bind(key).first()).provider,'orna_cloud');
    await db.prepare("UPDATE orna_settings SET pdf_storage_provider='orna_cloud' WHERE user_id='a'").run();


    assert.deepEqual(await (await put(pdf)).json(),{status:'stored'});
    assert.deepEqual(await (await put(pdf)).json(),{status:'stored'});
    assert.equal((await request(path+'/content','GET',undefined,null)).status,401);
    assert.equal(await (await request(path+'/content')).text(),pdf);
    const objects=await bucket.list({prefix:'a/'});
    assert.equal(objects.objects.length,1);
    assert.ok(objects.objects[0].key.endsWith('/我的 PDF.pdf'));
    const range=await request(path+'/content','GET',undefined,'a',{Range:'bytes=0-4'});
    assert.equal(range.status,206);assert.equal(await range.text(),'%PDF-');
    const directOpen=await request(path+'/open-direct','POST');assert.equal(directOpen.status,200);assert.equal((await request(path+'/open-direct','POST',undefined,'b')).status,403);
    const {url:directUrl,cache_version}=await directOpen.json();
    const directRead=new URL(directUrl);assert.equal(directRead.hostname,target.hostname);assert.equal(directRead.pathname,target.pathname);assert.ok(directRead.searchParams.get('X-Amz-Signature'));assert.equal(directRead.searchParams.get('X-Amz-Expires'),'7200');
    assert.match(cache_version,/^[A-Za-z0-9_-]{43}$/);
    const version=async()=>(await (await request(path+'/open-direct','POST')).json()).cache_version;
    assert.equal(await version(),cache_version);
    await bucket.put(objectKey,pdf);
    assert.notEqual(await version(),cache_version,'a new object generation invalidates the cached copy');
    const open=await request(path+'/open','POST');assert.equal(open.status,200);
    const {url}=await open.json();
    assert.equal(new URL(url).origin,'https://swordlab.dev');assert.ok(!url.includes('a'.repeat(43)));
    assert.equal(await (await worker.fetch(new Request(url),env,{})).text(),pdf);
    const readTicket=new URL(url);
    const wrongRecord=new URL(url);wrongRecord.pathname='/api/orna/v1/pdf/'+'A'.repeat(43)+'/content';
    assert.equal((await worker.fetch(new Request(wrongRecord),env,{})).status,401);
    assert.equal((await worker.fetch(new Request(readTicket,{headers:{authorization:'Bearer '+'b'.repeat(43)}}),env,{})).status,403);
    assert.equal((await lib('push',{changes:[mutation({...p,title:'Renamed'},3)]})).status,200);
    assert.deepEqual(await (await request(path)).json(),{status:'stored'});
    const renamed=await bucket.list({prefix:'a/'});
    assert.deepEqual(await usage(),{storage_bytes:Buffer.byteLength(pdf)});
    assert.equal(renamed.objects.length,1);assert.ok(renamed.objects[0].key.endsWith('/Renamed.pdf'));
    assert.equal(await (await request(path+'/content')).text(),pdf);
    await db.prepare(`UPDATE orna_settings SET ${flag}=0,${otherFlag}=1 WHERE user_id='a'`).run();
    assert.equal((await request(path+'/content')).status,409);
    assert.equal(await version(),undefined);
    await db.prepare(`UPDATE orna_settings SET ${flag}=1 WHERE user_id='a'`).run();
    assert.equal((await meta({page_count:123,cover:jpeg.toString('base64')})).status,200);
    assert.equal((await bucket.list({prefix:'covers/a/'})).objects.length,1);
    assert.deepEqual(await usage(),{storage_bytes:Buffer.byteLength(pdf)+jpeg.length});
    assert.equal((await lib('push',{changes:[mutation(null,4)]})).status,200);
    assert.equal((await request(coverPath)).status,403);
    assert.equal((await bucket.list({prefix:'covers/a/'})).objects.length,0);
    assert.equal(await db.prepare('SELECT 1 FROM orna_pdf_metadata WHERE user_id=? AND record_key=?').bind('a',key).first(),null);
    assert.equal((await request(path+'/content')).status,404);
    assert.equal((await bucket.list({prefix:'a/'})).objects.length,0);
    assert.deepEqual(await usage(),{storage_bytes:0});
    assert.equal((await lib('push',{changes:[mutation(p,5)]})).status,200);
    const stale=(await (await control('upload-start')).json()).session;
    assert.equal((await lib('push',{changes:[mutation(null,6)]})).status,200);
    assert.equal((await lib('push',{changes:[mutation(p,7)]})).status,200);
    assert.equal((await control('upload-part',{session:stale,partNumber:1,size:pdf.length})).status,409);
    const fresh=(await (await control('upload-start')).json()).session;
    assert.equal((await lib('push',{changes:[mutation({...p,title:'New filename'},8)]})).status,200);
    assert.equal((await control('upload-part',{session:fresh,partNumber:1,size:pdf.length})).status,409);
    // Legacy Worker upload publishes the actual R2 size through the same CAS.
    assert.equal((await put(pdf)).status,200);
    assert.deepEqual(await usage(),{storage_bytes:Buffer.byteLength(pdf)});
    assert.equal((await meta({page_count:123,cover:jpeg.toString('base64')})).status,200);
    const revokeToken='r'.repeat(43);
    await seedDevice(db,revokeToken,'a'.repeat(32),'a',now+3600000);
    const issued=await worker.fetch(new Request('https://swordlab.dev/api/orna/v1/'+path+'/open',{method:'POST',headers:{authorization:'Bearer '+revokeToken}}),env,{});
    assert.equal(issued.status,200);
    const revokedUrl=(await issued.json()).url;
    assert.equal((await worker.fetch(new Request(revokedUrl),env,{})).status,200);
    assert.equal((await worker.fetch(new Request('https://swordlab.dev/api/orna/v1/account/logout',{method:'POST',headers:{authorization:'Bearer '+revokeToken,'content-type':'application/json'},body:'{}'}),env,{})).status,200);
    assert.equal((await worker.fetch(new Request(revokedUrl),env,{})).status,401);
    const retainedCatalog=await (await lib('list',{after:0})).json();
    const retainedPdfKeys=(await bucket.list({prefix:'a/'})).objects.map(o=>o.key);
    const retainedCoverKeys=(await bucket.list({prefix:'covers/a/'})).objects.map(o=>o.key);
    const retainedUsage=await usage();
    assert.ok(retainedPdfKeys.length>0&&retainedCoverKeys.length>0);
    const settings=await (await request('settings')).json();
    assert.equal((await request('settings','POST',JSON.stringify({sync_mode:'off',confirm_disable:true,expected_updated_at:settings.updated_at}),'a',{'content-type':'application/json'})).status,200);
    assert.equal((await request(coverPath)).status,403);
    assert.equal((await request(path+'/content')).status,409);
    assert.equal((await lib('list',{after:0})).status,409);
    assert.deepEqual((await bucket.list({prefix:'a/'})).objects.map(o=>o.key),retainedPdfKeys);
    assert.deepEqual((await bucket.list({prefix:'covers/a/'})).objects.map(o=>o.key),retainedCoverKeys);
    assert.deepEqual(await usage(),retainedUsage);
    const paused=await (await request('settings')).json();
    assert.equal((await request('settings','POST',JSON.stringify({sync_mode:'orna_cloud',sync_local_pdfs:paused.sync_local_pdfs,store_online_pdfs:paused.store_online_pdfs,expected_updated_at:paused.updated_at}),'a',{'content-type':'application/json'})).status,200);
    assert.deepEqual(await (await lib('list',{after:0})).json(),retainedCatalog);
    assert.equal(await (await request(path+'/content')).text(),pdf);
    assert.deepEqual(Buffer.from(await (await request(coverPath)).arrayBuffer()),jpeg);
    assert.deepEqual(await usage(),retainedUsage);

    // Two authenticated devices, including a pre-issued native reader ticket.
    const deviceToken='d'.repeat(43);
    await seedDevice(db,deviceToken,'a'.repeat(32),'a',now+3600000);
    const deviceOpen=await request(path+'/open','POST',undefined,'d');
    assert.equal(deviceOpen.status,200);
    const deviceUrl=(await deviceOpen.json()).url;
    const lostAt=Date.now()-86400000;
    assert.equal(await (await request(path+'/content')).text(),pdf);
    await db.prepare('DELETE FROM orna_subscriptions').run();
    assert.equal((await request('billing/entitlements')).status,200,'billing remains available to Free users');
    const denied=async()=>{
      for(const who of ['a','d']){
        assert.equal((await request(path+'/content','GET',undefined,who)).status,409);
        assert.equal((await request(path+'/open-direct','POST',undefined,who)).status,409);
        assert.equal((await request(path+'/upload-start','POST','{}',who,{'content-type':'application/json'})).status,409);
        assert.equal((await request(coverPath,'GET',undefined,who)).status,409);
        assert.equal((await request('library/list','POST','{"after":0}',who,{'content-type':'application/json'})).status,409);
        assert.equal((await request('library/push','POST',JSON.stringify({changes:[mutation(null,9)]}),who,{'content-type':'application/json'})).status,409);
        assert.equal((await request('progress/pull','POST',JSON.stringify({keys:[key]}),who,{'content-type':'application/json'})).status,409);
        assert.equal((await request('progress/push','POST',JSON.stringify({changes:[{key,page:99,base_revision:0,device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()}]}),who,{'content-type':'application/json'})).status,409);
        assert.equal((await request('pdf-metadata/'+key,'POST',JSON.stringify({page_count:99}),who,{'content-type':'application/json'})).status,409);
        assert.equal((await request(path,'PUT',pdf,who,{'content-type':'application/pdf'})).status,409);
      }
      assert.equal((await worker.fetch(new Request(deviceUrl),env,{})).status,409);
      assert.deepEqual((await bucket.list({prefix:'a/'})).objects.map(o=>o.key),retainedPdfKeys);
      assert.deepEqual((await bucket.list({prefix:'covers/a/'})).objects.map(o=>o.key),retainedCoverKeys);
      assert.deepEqual(await usage(),retainedUsage);
    };
    // Never-entitled legacy Free accounts must be blocked too, even with
    // persisted Cloud Sync enabled and no retention journal.
    const freeSettings=await (await request('settings')).json();
    assert.equal(freeSettings.sync_mode,'off');
    assert.equal(freeSettings.sync_local_pdfs,false);
    assert.equal(freeSettings.store_online_pdfs,false);
    assert.equal(freeSettings.local_pdf_progress_sync,false);
    assert.deepEqual(freeSettings.providers.filter(p=>p.available).map(p=>p.mode),['off']);
    for(const who of ['a','b','d']){
      const cfg=await (await request('settings','GET',undefined,who)).json();
      const enable=await request('settings','POST',JSON.stringify({sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:false,expected_updated_at:cfg.updated_at}),who,{'content-type':'application/json'});
      assert.equal(enable.status,403);
      assert.equal((await enable.json()).error,'cloud_sync_not_entitled');
      assert.equal((await request('library/consent','POST','{"version":1}',who,{'content-type':'application/json'})).status,409);
    }
    assert.equal((await db.prepare("SELECT sync_mode FROM orna_settings WHERE user_id='a'").first()).sync_mode,'orna_cloud','do not erase stored preference');
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_cloud_retention WHERE user_id='a'").first()).n,0,'do not invent a retention deadline');
    await denied();
    // Direct service calls must also reject stale entitlement state inside
    // the D1 transaction, not just in the router.
    const {libraryRequest}=await import('../src/products/orna/library.mjs');
    const {progressRequest}=await import('../src/products/orna/progress.mjs');
    const {setSettings}=await import('../src/products/orna/settings.mjs');
    assert.equal((await libraryRequest(db,'a','list',{after:0},Date.now(),true)).status,409);
    assert.equal((await libraryRequest(db,'a','push',{changes:[mutation(null,9)]},Date.now(),true)).status,409);
    assert.equal((await progressRequest(db,'a','pull',{keys:[key]},Date.now(),true)).status,409);
    const freeChange={key,page:99,base_revision:0,device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()};
    assert.equal((await progressRequest(db,'a','push',{changes:[freeChange]},Date.now(),true)).status,409);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_progress WHERE user_id='a'").first()).n,0);
    assert.equal(await setSettings(db,'a',{sync_mode:'orna_cloud'},Date.now(),true),null);
    await db.prepare('INSERT INTO orna_cloud_retention(user_id,records_delete_at,lost_at,checked_at) VALUES (?,?,?,?)').bind('a',lostAt+LEGACY_RETENTION_MS,lostAt,lostAt).run();
    await denied();
    const renewedAt=Date.now();
    await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'plus','active',?,?,0,?)").bind('a',renewedAt-1000,renewedAt+86400000,renewedAt).run();
    assert.deepEqual(await (await lib('list',{after:0})).json(),retainedCatalog);
    if(local){
      for(const who of ['a','d']){
        for(const [op,method,body] of [['content','GET'],['open','POST'],['open-direct','POST'],['upload-start','POST','{}']]){
          const res=await request(path+'/'+op,method,body,who,{'content-type':'application/json'});
          assert.equal(res.status,403,op);
          assert.equal((await res.json()).error,'pdf_storage_not_entitled');
        }
        assert.equal((await request(path,'GET',undefined,who)).status,403);
        assert.equal((await put(pdf,who)).status,403);
        assert.equal((await request('progress/pull','POST',JSON.stringify({keys:[key]}),who,{'content-type':'application/json'})).status,200);
      }
      const progressKey=createHash('sha256').update(JSON.stringify(['orna-progress-v1','a','local:'+p.local_id])).digest('base64url');
      const change={key:progressKey,page:86,base_revision:0,device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()};
      const pushed=await request('progress/push','POST',JSON.stringify({changes:[change]}),'a',{'content-type':'application/json'});
      assert.equal(pushed.status,200,await pushed.clone().text());
      assert.equal((await pushed.json()).results[0].status,'applied');
      const pulled=await request('progress/pull','POST',JSON.stringify({keys:[progressKey]}),'d',{'content-type':'application/json'});
      assert.equal((await pulled.json()).records[0].page,86);
      assert.equal((await worker.fetch(new Request(deviceUrl),env,{})).status,403);
      assert.deepEqual(Buffer.from(await (await request(coverPath)).arrayBuffer()),jpeg);
      assert.deepEqual(await usage(),retainedUsage);
      await db.prepare("INSERT INTO orna_admin_grants(user_id,plan,started_at,ends_at,updated_by) VALUES ('a','pro',?,?,'test-admin')").bind(renewedAt-1000,renewedAt+86400000).run();
      const extra={...p,local_id:crypto.randomUUID(),title:'Extra file'};
      const extraKey=createHash('sha256').update(JSON.stringify(['orna-library-v1','a',extra.source,extra.local_id])).digest('base64url');
      const create={key:extraKey,payload:extra,base_revision:0,mutation_id:crypto.randomUUID()};
      assert.equal((await lib('push',{changes:[create]})).status,200);
      const extraPath='pdf/'+extraKey;
      const extraPut=()=>request(extraPath,'PUT',pdf,'a',{'content-type':'application/pdf'});
      assert.equal((await extraPut()).status,200,'admin Pro grant can commit a local PDF despite paid Plus');
      await db.prepare("DELETE FROM orna_admin_grants WHERE user_id='a'").run();
      assert.equal((await extraPut()).status,403,'Plus cannot overwrite local archive');
      await db.prepare("UPDATE orna_subscriptions SET plan='pro' WHERE user_id='a'").run();
      assert.equal((await lib('push',{changes:[{...create,payload:null,base_revision:1,mutation_id:crypto.randomUUID()}]})).status,200);
      assert.deepEqual(await usage(),retainedUsage);
    }
    assert.equal(await (await request(path+'/content','GET',undefined,'d')).text(),pdf);
    assert.equal((await worker.fetch(new Request(deviceUrl),env,{})).status,200);
    assert.deepEqual(Buffer.from(await (await request(coverPath)).arrayBuffer()),jpeg);
    const past=Date.now()-365*86400000;
    await db.batch([
      db.prepare("DELETE FROM orna_subscriptions WHERE user_id='a'"),
      db.prepare("UPDATE orna_cloud_retention SET eligible_until=NULL,records_delete_at=?,lost_at=?,checked_at=? WHERE user_id='a'").bind(past+LEGACY_RETENTION_MS,past,past)
    ]);
    // Exact deadline enforcement does not depend on cron.
    await denied();
    const expiry=await db.prepare("SELECT records_delete_at FROM orna_cloud_retention WHERE user_id='a'").first();
    assert.equal(expiry.records_delete_at,past+LEGACY_RETENTION_MS);
    // A late Pro grant restores access to the surviving catalog and objects.
    await setAccountGrant(db,'a',{plan:'pro',ends_at:Date.now()+86400000},'fixture');
    for(const who of ['a','d']){
      const config=await (await request('settings','GET',undefined,who)).json();
      assert.equal(config.sync_mode,'orna_cloud');
      assert.equal(config.fresh_library_required,undefined);
    }
    assert.equal((await db.prepare("SELECT records_delete_at FROM orna_cloud_retention WHERE user_id='a'").first()).records_delete_at,past+LEGACY_RETENTION_MS);
    assert.equal((await lib('list',{after:0})).status,200);
    assert.equal(await (await request(path+'/content','GET',undefined,'d')).text(),pdf);
    assert.deepEqual(Buffer.from(await (await request(coverPath)).arrayBuffer()),jpeg);
    assert.equal((await worker.fetch(new Request(deviceUrl),env,{})).status,200);
    for(const k of [...retainedPdfKeys,...retainedCoverKeys])assert.ok(await bucket.head(k));
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_expired_cloud_datasets WHERE user_id='a'").first()).n,0);

    assert.equal((await request(path+'/content','GET',undefined,'b')).status,409);
    // Current catalog and read tickets remain usable after schema contraction.
    for(const table of ['orna_expired_cloud_rows','orna_expired_cloud_datasets','orna_cloud_retention'])
      await db.prepare('DROP TABLE '+table).run();
    assert.equal((await lib('list',{after:0})).status,200);
    assert.equal(await (await request(path+'/content','GET',undefined,'d')).text(),pdf);
    assert.deepEqual(Buffer.from(await (await request(coverPath)).arrayBuffer()),jpeg);
    assert.equal((await worker.fetch(new Request(deviceUrl),env,{})).status,200);
    assert.equal((await request('progress/pull','POST',JSON.stringify({keys:[key]}),'a',{'content-type':'application/json'})).status,200);
    for(const k of [...retainedPdfKeys,...retainedCoverKeys])assert.ok(await bucket.head(k));
  }finally{await mf.dispose();}
});
