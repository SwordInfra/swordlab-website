import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {beginExport,exportPage,allowExportAttempt} from '../src/products/orna/cloud-export.mjs';
const secret='test-secret-for-export-not-for-production-0123456789';
const session=(id='a',sid='session-a')=>({user:{id,emailVerified:true},session:{id:sid}});
const key=n=>String(n).padStart(43,'0');
async function fixture(){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 for(const name of ['0001_auth','0003_orna_progress','0005_orna_library','0017_orna_progress_operation_time','0041_orna_cloud_export','0004_orna_settings','0008_orna_pdf_objects','0028_orna_pdf_upload_reservations','0042_orna_cloud_reset','0050_orna_reading_activity'])db.exec(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8'));
 for(const id of ['a','b']){db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,1,1)').run(id,id,id+'@test.invalid');db.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at) VALUES (?,1,1)').run(id);}
 const adapter={prepare(sql){return {bind(...args){return {sql,args,async first(){return db.prepare(sql).get(...args)||null;}};}};},async batch(stmts){db.exec('BEGIN');try{const rows=stmts.map(({sql,args})=>({results:db.prepare(sql).all(...args)}));db.exec('COMMIT');return rows;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const record=(id,n,payload)=>db.prepare('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES (?,?,?,1,?, ?,1)').run(id,key(n),payload===null?null:JSON.stringify(payload),n,'m'.repeat(36));
 const progress=(id,n,page)=>db.prepare('INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at,operation_at) VALUES (?,?,?,1,?,?,2,1)').run(id,key(n),page,'d'.repeat(36),'m'.repeat(36));
 return {db,adapter,record,progress};
}
const category={kind:'category',id:'4fe2c715-9ba0-4b26-9690-78e744a421a1',name:'Books'};
const pdf={kind:'record',source:'local_pdf',url:'file:///tmp/book.pdf',local_id:'4fe2c715-9ba0-4b26-9690-78e744a421a1',content_hash:null,title:'Book',category_id:null,reading_status:'reading',created_at:1};
async function collect(adapter,token,s=session(),now=1000000){const pages=[];while(token){const p=await exportPage(adapter,secret,s,token,now);pages.push(p);token=p.next;}return pages;}
test('owner-scoped bounded pages include full live cloud metadata and unmatched progress only',async()=>{const {db,adapter,record,progress}=await fixture();try{
 record('a',1,category);record('a',2,pdf);record('a',3,null);record('b',1,{...category,name:'Other'});progress('a',9,25);progress('b',9,999);
 db.prepare("INSERT INTO orna_reading_summary VALUES ('a','2026-12-19',40,1),('a','ALL',40,1),('b','2026-12-19',900,1)").run();
 for(let n=4;n<130;n++)record('a',n,{...category,id:'category-'+n,name:'長'.repeat(128)});
 const start=await beginExport(adapter,secret,session(),1000000);const pages=await collect(adapter,start.next);
 const records=pages.filter(p=>p.section==='catalog').flatMap(p=>p.items);const pagesProgress=pages.filter(p=>p.section==='progress').flatMap(p=>p.items);
 assert.deepEqual(pages.filter(p=>p.section==='reading_activity').flatMap(p=>p.items),[{date:'2026-12-19',read_seconds:40}]);
 assert.equal(records.length,128);assert.ok(pages.length>2);assert.ok(pages.every(p=>p.items.length<=50));assert.equal(records[0].payload.name,'Books');assert.equal(records[1].payload.url,pdf.url);assert.match(records[1].progress_key,/^[A-Za-z0-9_-]{43}$/);assert.deepEqual(pagesProgress,[{key:key(9),page:25,updated_at:2,operation_at:1}]);assert.doesNotMatch(JSON.stringify(pages),/Other|999|device_id|mutation_id|user_id|cover_key|object_key/);
 }finally{db.close();}});
test('snapshot rejects changes in either table, other-account writes do not invalidate it',async()=>{const {db,adapter,record,progress}=await fixture();try{
 record('a',1,category);let start=await beginExport(adapter,secret,session(),1000000);record('b',1,category);await exportPage(adapter,secret,session(),start.next,1000000);progress('a',1,2);await assert.rejects(exportPage(adapter,secret,session(),start.next,1000000),/export_changed/);
 start=await beginExport(adapter,secret,session(),1000000);db.prepare('UPDATE orna_library SET payload=NULL WHERE user_id=?').run('a');await assert.rejects(exportPage(adapter,secret,session(),start.next,1000000),/export_changed/);
 start=await beginExport(adapter,secret,session(),1000000);db.prepare('DELETE FROM orna_progress WHERE user_id=?').run('a');await assert.rejects(exportPage(adapter,secret,session(),start.next,1000000),/export_changed/);
 }finally{db.close();}});
test('empty export, tampered/expired/cross-owner/cross-session authorizations and rate limiting',async()=>{const {db,adapter}=await fixture();try{
 const start=await beginExport(adapter,secret,session(),1000000);assert.deepEqual((await collect(adapter,start.next)).flatMap(p=>p.items),[]);
 for(const s of [session('b','session-b'),session('a','another-session')])await assert.rejects(exportPage(adapter,secret,s,start.next,1000000),/export_authorization_invalid/);
 await assert.rejects(exportPage(adapter,secret,session(),start.next+'x',1000000),/export_authorization_invalid/);
 await assert.rejects(exportPage(adapter,secret,session(),start.next,1000000+901000),/export_authorization_invalid/);
 for(let i=0;i<5;i++)assert.equal(await allowExportAttempt(adapter,'a',1000000),true);
 assert.equal(await allowExportAttempt(adapter,'a',1000000),false);assert.equal(await allowExportAttempt(adapter,'b',1000000),true);assert.equal(await allowExportAttempt(adapter,'a',1600001),true);
 db.prepare('DELETE FROM user WHERE id=?').run('a');assert.equal(db.prepare('SELECT count(*) n FROM orna_export_state WHERE user_id=?').get('a').n,0);
 }finally{db.close();}});

test('Console exposes one metadata-only download, all four pages share navigation and locales',async()=>{
 const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
 for(const path of ['index.html','devices/index.html','subscription/index.html','data/index.html']){
  const html=await read('public/console/orna/'+path);assert.match(html,/href="\/console\/orna\/data\/"/);
  assert.equal((html.match(/aria-current="page"/g)||[]).length,2);
 }
 const page=await read('public/console/orna/data/index.html');assert.match(page,/PDF files are not included\./);assert.match(page,/type="password"/);assert.doesNotMatch(page,/id="(?:import|restore)-/);
 const {runInNewContext}=await import('node:vm');const context={};runInNewContext(await read('public/assets/site-i18n-catalog.js'),context);
 for(const locale of ['zh-CN','zh-TW','ja'])for(const key of ['Data Management','Download cloud data','PDF files are not included.','Your library changed during export. Please try again.'])assert.ok(context.SwordLabTranslations[locale][key],locale+': '+key);
});
test('browser builds one portable JSON file from bounded pages; failures and cancellation never return a partial file',async()=>{
 const {collectCloudExport}=await import('../public/assets/orna-data-export.mjs');
 const start={format:'orna-cloud-metadata',schema_version:1,exported_at:'2026-12-12T00:00:00Z',next:'a'};
 const pages={a:{section:'catalog',items:[{key:'r',payload:category}],next:'b'},b:{section:'catalog',items:[{key:'s',payload:pdf}],next:'c'},c:{section:'progress',items:[{key:'p',page:3}],next:'d'},d:{section:'reading_activity',items:[{date:'2026-12-19',read_seconds:40}],next:null}};
 const file=await collectCloudExport(start,async cursor=>pages[cursor]);assert.deepEqual(JSON.parse(await file.text()),{format:start.format,schema_version:1,exported_at:start.exported_at,catalog:[...pages.a.items,...pages.b.items],progress:pages.c.items,reading_activity:pages.d.items});
 const ac=new AbortController();await assert.rejects(collectCloudExport(start,async cursor=>{ac.abort();return pages[cursor];},ac.signal),{name:'AbortError'});
 await assert.rejects(collectCloudExport(start,async cursor=>{if(cursor==='b')throw Error('export_changed');return pages[cursor];}),/export_changed/);
 await assert.rejects(collectCloudExport(start,async()=>({...pages.a,next:null})),/export_unavailable/);
});
