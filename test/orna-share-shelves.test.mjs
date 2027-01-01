import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,readdir} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {expectedKey} from '../src/products/orna/library.mjs';
import {listShareShelves} from '../src/products/orna/share-shelves.mjs';
import {seedDevice} from './device-session-fixture.mjs';

test('iOS share lookup exposes only counts and the matching book in the current account',async t=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',
    d1Databases:{AUTH_DB:'share'},compatibilityDate:'2026-11-28'}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('AUTH_DB'),dir=new URL('../migrations/auth/',import.meta.url);
  for(const name of (await readdir(dir)).filter(x=>x.endsWith('.sql')).sort()){
    const sql=(await readFile(new URL(name,dir),'utf8')).replace(/^--.*$/gm,'');
    for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(x=>x.trim()).filter(Boolean))
      await db.prepare(stmt).run();
  }
  const run=(sql,...params)=>db.prepare(sql).bind(...params).run();
  const now=Date.now(),token='a'.repeat(43);
  const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'c'.repeat(32),BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
  const request=(body,auth=token)=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/library/list',{
    method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+auth,'X-Orna-Reset-Version':'0'},
    body:JSON.stringify(body)}),env,{waitUntil(){}});
  const read=async body=>{
    const response=await request(body);
    assert.equal(response.status,200,await response.clone().text());
    assert.match(response.headers.get('cache-control'),/no-store/);
    return response.json();
  };
  for(const id of ['a','b']){
    await run('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)',id,id,id+'@example.test',now,now);
    await run('INSERT INTO orna_library_state(user_id,consent_version,consented_at) VALUES (?,1,?)',id,now);
  }
  await seedDevice(db,token,'orna-ios-v1','a',now+3600000);
  await run("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES ('a','pro','active',?,?,0,?)",now-1000,now+3600000,now);
  const pdfUrl='https://example.test/download?book=1';
  const web={kind:'record',source:'web',url:pdfUrl+'#chapter',title:'Article',category_id:null,created_at:10};
  const pdf={...web,source:'online_pdf',url:pdfUrl,title:'Book',category_id:crypto.randomUUID()};
  const local={...web,source:'local_pdf',url:'file:///private/book.pdf',local_id:crypto.randomUUID(),title:'File'};
  const link={view:'share',web_key:await expectedKey('a',web),pdf_key:await expectedKey('a',pdf)};
  const file={view:'share',local_key:await expectedKey('a',local)};
  assert.equal((await request(link,'x'.repeat(43))).status,401);
  assert.equal((await request(link)).status,409);
  await run("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES ('a','orna_cloud',?)",now);
  assert.deepEqual(await read(link),{reset_version:0,shelves:[{id:null,name:'未分类',count:0}],existing:null});

  let seq=0;
  async function put(p,id='a',deleted=false){
    const key=await expectedKey(id,p);
    const payload=p.kind==='record'?{reading_status:'finished',content_hash:null,local_id:null,...p}:p;
    await run('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES (?,?,?,1,?,?,?)',
      id,key,deleted?null:JSON.stringify(payload),++seq,crypto.randomUUID(),now);
    return key;
  }
  const shelf={kind:'category',name:'Books',id:crypto.randomUUID()};
  const empty={...shelf,name:'Empty',id:crypto.randomUUID()};
  const foreign=await put(local,'b');
  await put({...shelf,name:'Private'},'b');
  await put(shelf);
  await put(empty);
  await put({...shelf,id:pdf.category_id},'a',true);
  await put({...web,url:'https://example.test/removed'},'a',true);
  await put({...local,category_id:shelf.id});
  await put(pdf);
  await put(web);
  const shelves=[{id:null,name:'未分类',count:2},{id:shelf.id,name:'Books',count:1},{id:empty.id,name:'Empty',count:0}];
  assert.deepEqual(await read(link),{reset_version:0,shelves,existing:{
    key:link.web_key,title:web.title,created_at:10,category_id:null}});
  assert.deepEqual(await read(file),{reset_version:0,shelves,existing:{
    key:file.local_key,title:local.title,created_at:10,category_id:shelf.id}});
  // A different fragment does not match the web entry. The PDF fallback
  // retains the original missing category ID for a subsequent guarded move.
  const otherKey=await expectedKey('a',{...web,url:pdfUrl+'#other'});
  assert.deepEqual((await read({...link,web_key:otherKey})).existing,{
    key:link.pdf_key,title:pdf.title,created_at:10,category_id:pdf.category_id});
  for(const input of [{...file,local_key:foreign},{...file,local_key:link.web_key},
    {...link,web_key:link.pdf_key,pdf_key:link.web_key},{...link,web_key:file.local_key,pdf_key:otherKey}])
    assert.deepEqual(await read(input),{reset_version:0,shelves,existing:null});

  for(const input of [{view:'share'},{view:'share',url:pdfUrl},{...link,after:0},{...link,...file},
    {view:'share',web_key:link.web_key},{...file,local_key:'a'.repeat(43)},{...file,local_key:null},
    {...link,web_key:[link.web_key]},{...link,pdf_key:link.pdf_key.slice(1)}])
    assert.equal((await request(input)).status,400);

  // A clear between access validation and the batch must fence the response.
  await run("INSERT INTO orna_cloud_reset(user_id,reset_version,clearing,cleared_at) VALUES ('a',1,0,?)",now);
  await assert.rejects(listShareShelves(db,'a',{reset_version:0},link),/reading_reset_required/);
  assert.equal((await listShareShelves(db,'a',{reset_version:1},link)).status,200);
  await run("UPDATE orna_cloud_reset SET clearing=1 WHERE user_id='a'");
  await assert.rejects(listShareShelves(db,'a',{reset_version:1},link),/clear_in_progress/);
});
