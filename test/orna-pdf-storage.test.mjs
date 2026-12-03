import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest} from '../src/shared/auth/extension.mjs';

for(const source of ['online_pdf','local_pdf'])test('private '+source+' archive: consent, ownership, original bytes, rename, range, delete',async()=>{
  const local=source==='local_pdf',flag=local?'sync_local_pdfs':'store_online_pdfs',otherFlag=local?'store_online_pdfs':'sync_local_pdfs';
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
    for(const name of ['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0011_orna_pdf_metadata','0012_orna_device_sessions']){
      const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),ORNA_STORAGE:bucket,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),ORNA_R2_ACCOUNT_ID:'a'.repeat(32),ORNA_R2_ACCESS_KEY_ID:'b'.repeat(32),ORNA_R2_SECRET_ACCESS_KEY:'c'.repeat(64)};
    const now=Date.now(),expires=new Date(now+3600000).toISOString();
    for(const user of ['a','b']){
      await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
      await db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
      await db.prepare('INSERT INTO extension_session VALUES (?,?,?,?)').bind(await digest(user.repeat(43)),'a'.repeat(32),user,now+3600000).run();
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
    const {session,partSize,maxBytes}=await start.json();
    assert.equal(partSize,8*1024*1024);assert.equal(maxBytes,1024**3);
    assert.equal((await control('upload-part',{session,partNumber:129,size:1})).status,400);
    assert.equal((await control('upload-part',{session,partNumber:128,size:partSize})).status,200);
    assert.equal((await control('upload-complete',{session,parts:[],size:1024**3+1})).status,400);
    assert.equal((await control('upload-part',{session,partNumber:1,size:partSize+1})).status,400);
    assert.equal((await control('upload-part',{session,partNumber:1,size:pdf.length},'b')).status,403);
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
    const directRead=new URL((await directOpen.json()).url);assert.equal(directRead.hostname,target.hostname);assert.equal(directRead.pathname,target.pathname);assert.ok(directRead.searchParams.get('X-Amz-Signature'));assert.equal(directRead.searchParams.get('X-Amz-Expires'),'7200');
    const open=await request(path+'/open','POST');assert.equal(open.status,200);
    const {url}=await open.json();
    assert.equal(new URL(url).origin,'https://swordlab.dev');assert.ok(!url.includes('a'.repeat(43)));
    assert.equal(await (await worker.fetch(new Request(url),env,{})).text(),pdf);
    assert.equal((await lib('push',{changes:[mutation({...p,title:'Renamed'},3)]})).status,200);
    assert.deepEqual(await (await request(path)).json(),{status:'stored'});
    const renamed=await bucket.list({prefix:'a/'});
    assert.deepEqual(await usage(),{storage_bytes:Buffer.byteLength(pdf)});
    assert.equal(renamed.objects.length,1);assert.ok(renamed.objects[0].key.endsWith('/Renamed.pdf'));
    assert.equal(await (await request(path+'/content')).text(),pdf);
    await db.prepare(`UPDATE orna_settings SET ${flag}=0,${otherFlag}=1 WHERE user_id='a'`).run();
    assert.equal((await request(path+'/content')).status,409);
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
    const settings=await (await request('settings')).json();
    assert.equal((await request('settings','POST',JSON.stringify({sync_mode:'off',confirm_disable:true,expected_updated_at:settings.updated_at}),'a',{'content-type':'application/json'})).status,200);
    assert.equal((await request(coverPath)).status,403);
    assert.equal((await bucket.list({prefix:'covers/a/'})).objects.length,0);
    assert.deepEqual(await usage(),{storage_bytes:0});

  }finally{await mf.dispose();}
});
