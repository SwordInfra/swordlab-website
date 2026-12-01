import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest} from '../src/shared/auth/extension.mjs';

test('private online PDF archive: consent, ownership, original bytes, rename, range, delete',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
    for(const name of ['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0008_orna_pdf_objects']){
      const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const env={AUTH_DB:db,ORNA_STORAGE:bucket,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
    const now=Date.now(),expires=new Date(now+3600000).toISOString();
    for(const user of ['a','b']){
      await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
      await db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
      await db.prepare('INSERT INTO extension_session VALUES (?,?,?,?)').bind(await digest(user.repeat(43)),'a'.repeat(32),user,now+3600000).run();
      await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at,store_online_pdfs) VALUES (?,'orna_cloud',?,1)").bind(user,now).run();
    }
    const p={kind:'record',source:'online_pdf',url:'https://example.test/a.pdf',local_id:null,content_hash:null,title:'我的 PDF',category_id:null,reading_status:'reading',created_at:100};
    const key=createHash('sha256').update(JSON.stringify(['orna-library-v1','a',p.source,p.url])).digest('base64url');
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
    assert.deepEqual(await (await put(pdf)).json(),{status:'stored'});
    assert.deepEqual(await (await put(pdf)).json(),{status:'stored'});
    assert.equal((await request(path+'/content','GET',undefined,null)).status,401);
    assert.equal(await (await request(path+'/content')).text(),pdf);
    const objects=await bucket.list({prefix:'a/'});
    assert.equal(objects.objects.length,1);
    assert.ok(objects.objects[0].key.endsWith('/我的 PDF.pdf'));
    const range=await request(path+'/content','GET',undefined,'a',{Range:'bytes=0-4'});
    assert.equal(range.status,206);assert.equal(await range.text(),'%PDF-');
    const open=await request(path+'/open','POST');assert.equal(open.status,200);
    const {url}=await open.json();
    assert.equal(new URL(url).origin,'https://swordlab.dev');assert.ok(!url.includes('a'.repeat(43)));
    assert.equal(await (await worker.fetch(new Request(url),env,{})).text(),pdf);
    assert.equal((await lib('push',{changes:[mutation({...p,title:'Renamed'},1)]})).status,200);
    assert.deepEqual(await (await request(path)).json(),{status:'stored'});
    const renamed=await bucket.list({prefix:'a/'});
    assert.equal(renamed.objects.length,1);assert.ok(renamed.objects[0].key.endsWith('/Renamed.pdf'));
    assert.equal(await (await request(path+'/content')).text(),pdf);
    await db.prepare("UPDATE orna_settings SET store_online_pdfs=0 WHERE user_id='a'").run();
    assert.equal((await request(path+'/content')).status,409);
    await db.prepare("UPDATE orna_settings SET store_online_pdfs=1 WHERE user_id='a'").run();
    assert.equal((await lib('push',{changes:[mutation(null,2)]})).status,200);
    assert.equal((await request(path+'/content')).status,404);
    assert.equal((await bucket.list({prefix:'a/'})).objects.length,0);
  }finally{await mf.dispose();}
});
