import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {reserveExternalFolder,reserveExternalUpload,checkpointExternalUpload,publishExternalPdf,readExternalUpload} from '../src/products/orna/external-pdf-locators.mjs';

const now=1700000000000,record='a'.repeat(42)+'A',other='b'.repeat(43),conn='c'.repeat(43),otherConn='d'.repeat(43),generation='11111111-1111-4111-8111-111111111111',attempt='22222222-2222-4222-8222-222222222222',checksum=createHash('sha256').update('%PDF-').update(new Uint8Array(262145-5)).digest('hex');
const base={userId:'owner',recordKey:record,provider:'google_drive',connectionId:conn,connectionVersion:1,settingsVersion:100,pdfGeneration:generation,uploadId:attempt,targetKey:'drive-file-1',filename:'paper.pdf',size:262145,checksum};
const migrations=new URL('../migrations/auth/',import.meta.url);
const sql=async file=>readFile(new URL(file,migrations),'utf8');
async function setup(){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec('PRAGMA foreign_keys=ON');
 for(const file of (await readdir(migrations)).filter(f=>f.endsWith('.sql')&&f<'0048').sort())sqlite.exec(await sql(file));
 const db={prepare(query){return {all:async()=>({results:sqlite.prepare(query).all()}),bind(...args){const run=()=>({meta:{changes:Number(sqlite.prepare(query).run(...args).changes)}});return {first:async()=>sqlite.prepare(query).get(...args)??null,all:async()=>({results:sqlite.prepare(query).all(...args)}),run:async()=>run(),execute:()=>/^\s*SELECT/i.test(query)?{results:sqlite.prepare(query).all(...args)}:run()};}};},async batch(stmts){sqlite.exec('BEGIN');try{const result=stmts.map(s=>s.execute());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 for(const u of ['owner','other'])sqlite.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').run(u,u,u+'@example.test',now,now);
 for(const [user,id,provider] of [['owner',conn,'google_drive'],['other',otherConn,'dropbox']]){
  sqlite.prepare("INSERT INTO orna_storage_connections(connection_id,user_id,provider,external_account_id,display_identity,status,encrypted_refresh_token,updated_at) VALUES (?,?,?,?,?,'connected','ciphertext',?)").run(id,user,provider,'account-'+user,user,now);
  sqlite.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at,store_online_pdfs,sync_local_pdfs,pdf_storage_provider) VALUES (?,'orna_cloud',100,1,1,?)").run(user,provider);
  sqlite.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at,sequence) VALUES (?,1,?,2)').run(user,now);
  sqlite.prepare("INSERT INTO orna_admin_grants(user_id,plan,started_at,ends_at,updated_by) VALUES (?,'pro',?,?,'test-admin')").run(user,now-1,now+3600000);
  for(const [key,sequence] of [[record,1],[other,2]])sqlite.prepare('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at,pdf_generation) VALUES (?,?,?,1,?,?,?,?)').run(user,key,JSON.stringify({kind:'record',source:'online_pdf',title:'paper.pdf'}),sequence,generation,now,generation);
 }
 sqlite.prepare("INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES ('r2-key','owner',?,?)").run(other,now);
 sqlite.prepare("INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES ('owner',?,'r2-key','old.pdf')").run(other);
 sqlite.prepare("UPDATE orna_pdf_objects SET committed=1,size_bytes=42 WHERE object_key='r2-key'").run();
 sqlite.exec(await sql('0048_orna_external_pdf_locators.sql'));
 sqlite.exec(await sql('0049_orna_external_upload_lease.sql'));
 sqlite.exec(await sql('0052_orna_account_reading_reset.sql'));
 sqlite.exec(await sql('0053_orna_external_source_hash.sql'));
 return {sqlite,db};
}
test('migration preserves R2 view and quota; folder and upload reservations are owner-bound and stable',async()=>{
 const {sqlite,db}=await setup();
 try{
  const old=sqlite.prepare('SELECT * FROM orna_pdf_locations').get();assert.equal(old.provider,'orna_cloud');assert.equal(old.object_id,'r2-key');assert.equal(old.size_bytes,42);
  assert.equal(await reserveExternalFolder(db,{...base,folderId:'folder-1'},now),'folder-1');
  assert.equal(await reserveExternalFolder(db,{...base,folderId:'folder-2'},now),'folder-1');
  assert.equal(await reserveExternalFolder(db,{...base,userId:'other',folderId:'bad'},now),null);
  assert.equal(await reserveExternalUpload(db,base,now),true);
  assert.equal(await reserveExternalUpload(db,{...base,uploadId:crypto.randomUUID(),targetKey:'different'},now),false);
  assert.equal(await reserveExternalUpload(db,{...base,recordKey:other,uploadId:crypto.randomUUID()},now),false,'do not replace historical R2');
  assert.equal(await reserveExternalUpload(db,{...base,userId:'other'},now),false);
  const row=await readExternalUpload(db,'owner',record,attempt);
  assert.equal(row.target_key,base.targetKey);assert.equal(row.acknowledged_bytes,0);assert.equal(row.checkpoint_version,1);
  assert.equal(await readExternalUpload(db,'other',record,attempt),null);
 }finally{sqlite.close();}
});
test('checkpoint CAS and verified publication preserve quota and one authoritative locator',async()=>{
 const {sqlite,db}=await setup();
 try{
  assert.equal(await reserveExternalUpload(db,base,now),true);
  const {encryptUploadSession}=await import('../src/products/orna/storage-oauth.mjs');
  const encryptedSession=await encryptUploadSession({v1:Buffer.alloc(32,9).toString('base64url')},'v1',base,'private-session');
  assert.equal(await checkpointExternalUpload(db,base,{expectedVersion:1,offset:262144,encryptedSession:'https://example.test/private-session'},now),false);
  assert.equal(await checkpointExternalUpload(db,base,{expectedVersion:1,offset:262144,encryptedSession},now),true);
  assert.equal((await readExternalUpload(db,base.userId,base.recordKey,base.uploadId)).encrypted_session,encryptedSession);
  assert.equal(await checkpointExternalUpload(db,base,{expectedVersion:1,offset:262145},now),false);
  const file={objectId:base.targetKey,version:'3',size:base.size,checksum};
  assert.equal(await publishExternalPdf(db,base,file,now),false,'incomplete checkpoint');
  assert.equal(await checkpointExternalUpload(db,base,{expectedVersion:2,offset:base.size},now),true);
  assert.equal(await publishExternalPdf(db,base,{...file,checksum:'b'.repeat(64)},now),false);
  assert.equal(await publishExternalPdf(db,base,{...file,objectId:'wrong'},now),false);
  assert.equal(await publishExternalPdf(db,base,file,now),false,'unverified source');
  sqlite.exec("UPDATE orna_external_pdf_uploads SET source_hashed_bytes=size_bytes,source_checksum=checksum");
  assert.equal(await publishExternalPdf(db,base,file,now),true);
  assert.equal(await readExternalUpload(db,'owner',record,attempt),null);
  const live=sqlite.prepare('SELECT * FROM orna_pdf_locations WHERE record_key=? AND user_id=?').get(record,'owner');
  assert.equal(live.provider,'google_drive');assert.equal(live.connection_id,conn);assert.equal(live.object_id,base.targetKey);assert.equal(live.size_bytes,base.size);
  assert.equal(sqlite.prepare("SELECT orna_storage_bytes AS n FROM user WHERE id='owner'").get().n,42);
  assert.equal(await publishExternalPdf(db,base,file,now),true,'lost commit reply is idempotent');
  sqlite.prepare("INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES ('collision','owner',?,?)").run(record,now);
  assert.throws(()=>sqlite.prepare("INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES ('owner',?,'collision','collision.pdf')").run(record),/pdf_location_conflict/);
  assert.throws(()=>sqlite.prepare("UPDATE orna_pdf_storage SET record_key=? WHERE object_key='r2-key'").run(record),/pdf_location_conflict/);
  sqlite.prepare("UPDATE orna_library SET payload=NULL WHERE user_id='owner' AND record_key=?").run(record);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM orna_external_pdf_locations').get().n,0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM orna_pdf_locations WHERE user_id='owner'").get().n,1);
 }finally{sqlite.close();}
});
test('revocation, generation, consent, settings, downgrade and cloud clearing fence in-flight publication',async()=>{
 for(const mutation of [
  "UPDATE orna_storage_connections SET status='disconnected',encrypted_refresh_token=NULL,version=2 WHERE user_id='owner'",
  "UPDATE orna_storage_connections SET operation_until=1700000001000 WHERE user_id='owner'",
  "UPDATE orna_settings SET updated_at=101 WHERE user_id='owner'",
  "UPDATE orna_settings SET sync_mode='off' WHERE user_id='owner'",
  "UPDATE orna_settings SET store_online_pdfs=0 WHERE user_id='owner'",
  "UPDATE orna_settings SET pdf_storage_provider='orna_cloud' WHERE user_id='owner'",
  "UPDATE orna_library SET pdf_generation='changed' WHERE user_id='owner'",
  "DELETE FROM orna_admin_grants WHERE user_id='owner'",
  "INSERT INTO orna_cloud_reset(user_id,reset_version,clearing) VALUES ('owner',1,1)",
  "INSERT INTO orna_cloud_reset(user_id,reset_version,clearing,cleared_at) VALUES ('owner',1,0,100)",
  "DELETE FROM orna_library_state WHERE user_id='owner'"
 ]){
  const {sqlite,db}=await setup();
  try{
   assert.equal(await reserveExternalUpload(db,base,now),true);
   assert.equal(await checkpointExternalUpload(db,base,{expectedVersion:1,offset:base.size},now),true);
   sqlite.exec("UPDATE orna_external_pdf_uploads SET source_hashed_bytes=size_bytes,source_checksum=checksum");
   sqlite.exec(mutation);
   assert.equal(await publishExternalPdf(db,base,{objectId:base.targetKey,version:'3',size:base.size,checksum},now),false,mutation);
   assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM orna_external_pdf_locations').get().n,0);
  }finally{sqlite.close();}
 }
});

test('upload capability encryption is bound to account, record and attempt and cannot be used as a refresh credential',async()=>{
 const {encryptUploadSession,decryptUploadSession,decryptRefreshToken}=await import('../src/products/orna/storage-oauth.mjs');
 const keys={v1:Buffer.alloc(32,9).toString('base64url')};
 const binding={userId:base.userId,provider:base.provider,connectionId:base.connectionId,recordKey:base.recordKey,uploadId:base.uploadId};
 const secret='https://www.googleapis.com/upload/drive/v3/files?upload_id=private';
 const encrypted=await encryptUploadSession(keys,'v1',binding,secret);
 assert.ok(!encrypted.includes('private'));
 assert.equal(await decryptUploadSession(keys,binding,encrypted),secret);
 assert.notEqual(await encryptUploadSession(keys,'v1',binding,secret),encrypted);
 for(const field of Object.keys(binding))await assert.rejects(decryptUploadSession(keys,{...binding,[field]:'different'},encrypted),/storage_session_invalid/);
 await assert.rejects(decryptRefreshToken(keys,{...binding,externalAccountId:'id'},encrypted),/storage_credential_invalid/);
});

test('Dropbox locator uses stable returned object ID and provider-specific checksum, survives disconnect, detaches on clear',async()=>{
 const {sqlite,db}=await setup();
 try{
  const b={...base,userId:'other',provider:'dropbox',connectionId:otherConn,targetKey:'/pdfs/unique.pdf',uploadId:crypto.randomUUID()};
  assert.equal(await reserveExternalUpload(db,b,now),true);
  assert.equal(await checkpointExternalUpload(db,b,{expectedVersion:1,offset:b.size},now),true);
  assert.equal(await publishExternalPdf(db,b,{objectId:'id:stable-file',version:'rev1',size:b.size,checksum},now),true);
  sqlite.exec("UPDATE orna_storage_connections SET status='disconnected',encrypted_refresh_token=NULL,version=2 WHERE user_id='other'");
  assert.equal(sqlite.prepare("SELECT object_id FROM orna_pdf_locations WHERE user_id='other'").get().object_id,'id:stable-file');
  sqlite.exec("DELETE FROM orna_library WHERE user_id='other'");
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM orna_external_pdf_locations WHERE user_id='other'").get().n,0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM orna_storage_connections WHERE user_id='other'").get().n,1);
 }finally{sqlite.close();}
});

test('all migrations and concurrent publication work on Miniflare D1, with cascade deletion and no R2 usage',async()=>{
 const {Miniflare,convertV4MiniflareOptions}=await import('miniflare');
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'external-pdf'},compatibilityDate:'2026-11-28'}));
 try{
  const db=await mf.getD1Database('AUTH_DB');
  for(const file of (await readdir(migrations)).filter(f=>f.endsWith('.sql')).sort()){
   const migration=(await sql(file)).replace(/^--.*$/gm,'');
   for(const stmt of migration.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  await db.batch([
   db.prepare("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('owner','Owner','owner@example.test',1,?,?)").bind(now,now),
   db.prepare("INSERT INTO orna_storage_connections(connection_id,user_id,provider,external_account_id,display_identity,status,encrypted_refresh_token,updated_at) VALUES (?,'owner','google_drive','account','Owner','connected','ciphertext',?)").bind(conn,now),
   db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at,store_online_pdfs,sync_local_pdfs,pdf_storage_provider) VALUES ('owner','orna_cloud',100,1,1,'google_drive')").bind(),
   db.prepare("INSERT INTO orna_library_state(user_id,consent_version,consented_at,sequence) VALUES ('owner',1,?,1)").bind(now),
   db.prepare("INSERT INTO orna_admin_grants(user_id,plan,started_at,ends_at,updated_by) VALUES ('owner','pro',?,?,'test')").bind(now-1,now+3600000),
   db.prepare("INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at,pdf_generation) VALUES ('owner',?,?,1,1,?,?,?)").bind(record,JSON.stringify({kind:'record',source:'online_pdf',title:'paper.pdf'}),generation,now,generation)
  ]);
  const reservations=await Promise.all([reserveExternalUpload(db,base,now),reserveExternalUpload(db,{...base,uploadId:crypto.randomUUID(),targetKey:'duplicate'},now)]);
  assert.equal(reservations.filter(Boolean).length,1);
  const winner=await db.prepare('SELECT upload_id,target_key FROM orna_external_pdf_uploads').first();
  const b={...base,uploadId:winner.upload_id,targetKey:winner.target_key};
  const steps=await Promise.all([checkpointExternalUpload(db,b,{expectedVersion:1,offset:b.size},now),checkpointExternalUpload(db,b,{expectedVersion:1,offset:b.size},now)]);
  assert.equal(steps.filter(Boolean).length,1);
  const file={objectId:b.targetKey,version:'1',size:b.size,checksum};
  await db.prepare('UPDATE orna_external_pdf_uploads SET source_hashed_bytes=size_bytes,source_checksum=checksum').run();
  assert.deepEqual(await Promise.all([publishExternalPdf(db,b,file,now),publishExternalPdf(db,b,file,now)]),[true,true]);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM orna_pdf_locations').first()).n,1);
  assert.equal((await db.prepare("SELECT orna_storage_bytes n FROM user WHERE id='owner'").first()).n,0);
  await db.prepare("DELETE FROM user WHERE id='owner'").run();
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM orna_pdf_locations').first()).n,0);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM orna_external_pdf_uploads').first()).n,0);
 }finally{await mf.dispose();}
});

test('Drive service reserves durable target, reconciles remote offsets and publishes only verified completion',async()=>{
 const {createDriveUploadService}=await import('../src/products/orna/external-pdf-upload-service.mjs');
 const {sqlite,db}=await setup();
 try{
  const ring={keys:{v1:Buffer.alloc(32,9).toString('base64url')},version:'v1'};
  const calls=[];let offset=0,complete=false;
  const file={id:'drive-file',version:'3',revisionId:'revision-1',size:base.size,sha256:checksum};
  const adapter={allocateId:async()=>calls.includes('folder')?'drive-file':'folder-1',ensureFolder:async()=>{calls.push('folder');},startUpload:async()=>{calls.push('start');return {session:'private-session'};},queryUpload:async()=>complete?{status:'complete',file}:{status:'incomplete',offset},uploadChunk:async(s,start,bytes)=>{calls.push('chunk');assert.equal(start,offset);offset+=bytes.length;complete=offset===base.size;return complete?{status:'complete',file}:{status:'incomplete',offset};},stat:async()=>{throw Error('drive_object_missing');}};
  const service=createDriveUploadService({db,ring,adapter,clock:()=>now});
  const input={...base,targetKey:undefined};
  const reserved=await service.begin(input);
  assert.equal(reserved.offset,0);assert.equal(reserved.uploadId,attempt);
  assert.equal(JSON.stringify(reserved).includes('private-session'),false);
  const bytes=new Uint8Array(262144);bytes.set(new TextEncoder().encode('%PDF-'));
  const first=await service.step(input,0,bytes);
  assert.equal(first.offset,262144);
  assert.equal((await service.step(input,0,bytes)).offset,262144,'retry must not resend acknowledged bytes');
  assert.equal(calls.filter(x=>x==='chunk').length,1);
  assert.equal((await service.step(input,262144,new Uint8Array(1))).status,'stored');
  assert.equal(sqlite.prepare("SELECT object_id FROM orna_external_pdf_locations WHERE user_id='owner'").get().object_id,'drive-file');
  assert.equal(calls.filter(x=>x==='start').length,1);
  assert.equal((await service.begin(input)).status,'stored');
  assert.equal((await service.step(input,262144,new Uint8Array(1))).status,'stored');
 }finally{sqlite.close();}
});

test('foreground lease blocks concurrent remote chunks and fences expired or revoked work',async()=>{
 const {createDriveUploadService}=await import('../src/products/orna/external-pdf-upload-service.mjs');
 const {acquireExternalUpload,checkpointExternalUpload,releaseExternalUpload}=await import('../src/products/orna/external-pdf-locators.mjs');
 const {sqlite,db}=await setup();
 try{
  const ring={keys:{v1:Buffer.alloc(32,9).toString('base64url')},version:'v1'};
  let started,release,calls=0,folder=false;
  const entered=new Promise(r=>{started=r}),gate=new Promise(r=>{release=r});
  const adapter={allocateId:async()=>folder?'drive-file':'folder-1',ensureFolder:async()=>{folder=true;},stat:async()=>{throw Error('drive_object_missing');},startUpload:async()=>({session:'private-session'}),uploadChunk:async()=>{calls++;started();await gate;return {status:'incomplete',offset:262144};}};
  const svc=createDriveUploadService({db,ring,adapter,clock:()=>now});
  const input={...base,targetKey:undefined},bytes=new Uint8Array(262144);
  bytes.set(new TextEncoder().encode('%PDF-'));
  await svc.begin(input);
  const pending=svc.step(input,0,bytes);
  await entered;
  await assert.rejects(svc.step(input,0,bytes),/pdf_upload_busy_or_changed/);
  sqlite.exec("UPDATE orna_storage_connections SET status='disconnected',encrypted_refresh_token=NULL,version=2 WHERE user_id='owner'");
  release();
  await assert.rejects(pending,/pdf_upload_changed/);
  assert.equal(calls,1);
  assert.equal((await readExternalUpload(db,'owner',record,attempt)).acknowledged_bytes,0);
  assert.equal((await readExternalUpload(db,'owner',record,attempt)).operation_id,null);
  await assert.rejects(svc.begin(input),/pdf_upload_changed/);
  sqlite.exec("UPDATE orna_storage_connections SET status='connected',encrypted_refresh_token='ciphertext',version=1 WHERE user_id='owner'");
  const b={...base,targetKey:'drive-file'};
  const lease=await acquireExternalUpload(db,b,now);
  assert.ok(lease);
  assert.equal(await checkpointExternalUpload(db,b,{expectedVersion:lease.checkpoint_version,offset:1},now+300001,lease.operation_id),false);
  const next=await acquireExternalUpload(db,b,now+300001);
  assert.ok(next);
  await releaseExternalUpload(db,b,lease.operation_id);
  assert.equal((await readExternalUpload(db,'owner',record,attempt)).operation_id,next.operation_id);
 }finally{sqlite.close();}
});

test('expired Drive session reconciles existing target and never publishes a checksum mismatch',async()=>{
 const {createDriveUploadService}=await import('../src/products/orna/external-pdf-upload-service.mjs');
 const {sqlite,db}=await setup();
 try{
  const ring={keys:{v1:Buffer.alloc(32,9).toString('base64url')},version:'v1'};
  let folder=false,expired=false,exists=false,starts=0,chunks=0;
  const file={id:'drive-file',version:'3',revisionId:'revision-1',size:base.size,sha256:'b'.repeat(64)};
  const adapter={allocateId:async()=>folder?'drive-file':'folder-1',ensureFolder:async()=>{folder=true;},
    stat:async()=>{if(exists)return file;throw Error('drive_object_missing');},
    startUpload:async()=>({session:'session-'+(++starts)}),
    queryUpload:async()=>expired?{status:'expired'}:{status:'incomplete',offset:262144},
    uploadChunk:async()=>{chunks++;return {status:'incomplete',offset:262144};}};
  const svc=createDriveUploadService({db,ring,adapter,clock:()=>now});
  const input={...base,targetKey:undefined},bytes=new Uint8Array(262144);
  bytes.set(new TextEncoder().encode('%PDF-'));
  await svc.begin(input);await svc.step(input,0,bytes);
  expired=true;exists=true;
  await assert.rejects(svc.step(input,262144,new Uint8Array(1)),/drive_integrity_mismatch/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM orna_external_pdf_locations').get().n,0);
  assert.equal(starts,1);
  exists=false;
  const resumed=await svc.step(input,262144,new Uint8Array(1));
  assert.equal(resumed.offset,0);assert.equal(starts,2);assert.equal(chunks,1);
  assert.equal((await readExternalUpload(db,'owner',record,attempt)).target_key,'drive-file');
 }finally{sqlite.close();}
});

test('authenticated external upload HTTP contract bounds input and never accepts a client-selected owner or locator',async()=>{
 const {externalPdfUploadRequest}=await import('../src/products/orna/external-pdf-upload-api.mjs');
 const {sqlite,db}=await setup();
 try{
  const device=crypto.randomUUID(),client='a'.repeat(32),token='a'.repeat(43);
  const {digest}=await import('../src/shared/auth/extension.mjs');
  sqlite.prepare("INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at,lease_expires_at,last_active_at) VALUES (?,'owner',?,'refresh-hash',?,?,?,?,?)").run(device,client,await digest(token),now+3600000,now,now+3600000,now);
  const config={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:client,ORNA_GOOGLE_DRIVE_CLIENT_ID:'g',ORNA_GOOGLE_DRIVE_CLIENT_SECRET:'s',ORNA_STORAGE_KEY_VERSION:'v1',ORNA_STORAGE_KEYRING:JSON.stringify({v1:Buffer.alloc(32,9).toString('base64url')})};
  let remote=0,folder=false,offset=0;
  const data=new TextEncoder().encode('%PDF-1.7\nhello\n%%EOF');
  const hash=Buffer.from(await crypto.subtle.digest('SHA-256',data)).toString('hex');
  const adapter={allocateId:async()=>{remote++;return folder?'drive-file':'folder-1';},ensureFolder:async()=>{folder=true;},stat:async()=>{throw Error('drive_object_missing');},startUpload:async()=>({session:'secret-session'}),uploadChunk:async(s,start,bytes)=>{remote++;offset+=bytes.length;return {status:'complete',file:{id:'drive-file',version:'3',revisionId:'revision-1',size:offset,sha256:hash}};}};
  const deps={registry:[{provider:'google_drive',available:true}],access:async()=>({accessToken:'secret-token',version:1,provider:'google_drive',expiresAt:now+3600000}),adapter:()=>adapter,clock:()=>now};
  const begin={upload_id:attempt,size_bytes:data.length,sha256:hash};
  const req=(op,body,headers={},user={id:'owner'},overrides={})=>externalPdfUploadRequest(config,new Request('https://swordlab.dev/api/orna/v1/pdf/'+record+'/'+op,{method:'POST',headers,body}),record,op,user,token,{...deps,...overrides});
  const start=(input=begin,user={id:'owner'},overrides={})=>req('external-upload-start',JSON.stringify(input),{'content-type':'application/json'},user,overrides);
  assert.equal((await start({...begin,user_id:'other'})).status,400);
  assert.equal((await start(begin,null)).status,401);
  assert.equal((await start(begin,{id:'owner'},{registry:[]})).status,409);
  assert.equal(remote,0);
  const response=await start();assert.equal(response.status,200,await response.clone().text());
  assert.deepEqual(await response.json(),{status:'uploading',uploadId:attempt,offset:0});
  const alias=await start({...begin,upload_id:crypto.randomUUID()});assert.equal((await alias.json()).uploadId,attempt);
  const stale=await start({...begin,sha256:'b'.repeat(64),upload_id:crypto.randomUUID()});
  assert.equal(stale.status,409);assert.deepEqual(await stale.json(),{error:'pdf_upload_restart_required',uploadId:attempt});
  const abandon=(input,user={id:'owner'},overrides={})=>req('external-upload-abandon',JSON.stringify(input),{'content-type':'application/json'},user,overrides);
  assert.equal((await abandon({upload_id:attempt,confirm:false})).status,400);
  assert.equal((await abandon({upload_id:attempt,confirm:true},{id:'other'})).status,401);
  const {acquireExternalUpload,releaseExternalUpload}=await import('../src/products/orna/external-pdf-locators.mjs');
  const snapshot={...base,targetKey:'drive-file',size:data.length,checksum:hash};
  const lease=await acquireExternalUpload(db,snapshot,now);assert.ok(lease);
  assert.equal((await abandon({upload_id:attempt,confirm:true})).status,409);
  await releaseExternalUpload(db,snapshot,lease.operation_id);
  const callsBeforeAbandon=remote;
  sqlite.exec("DELETE FROM orna_admin_grants WHERE user_id='owner'");
  assert.equal((await abandon({upload_id:attempt,confirm:true},{id:'owner'},{registry:[]})).status,200);
  assert.equal(remote,callsBeforeAbandon);
  assert.equal(await readExternalUpload(db,'owner',record,attempt),null);
  sqlite.prepare("INSERT INTO orna_admin_grants(user_id,plan,started_at,ends_at,updated_by) VALUES ('owner','pro',?,?,'test')").run(now-1,now+3600000);
  assert.equal((await start()).status,200);

  const headers={'content-type':'application/octet-stream','x-orna-upload-id':attempt,'x-orna-upload-offset':'0','x-orna-chunk-sha256':hash};
  assert.equal((await req('external-upload-step',data,{...headers,'x-orna-chunk-sha256':'b'.repeat(64)})).status,400);
  assert.equal((await req('external-upload-step',data,headers,{id:'other'})).status,401);
  assert.equal((await req('external-upload-step',data,{...headers,'content-length':String(8*1024**2+1)})).status,400);
  const done=await req('external-upload-step',data,headers);assert.equal(done.status,200,await done.clone().text());
  assert.deepEqual(await done.json(),{status:'stored',uploadId:attempt,offset:data.length});
  assert.equal((await req('external-upload-step',data,headers)).status,200);
  assert.equal((await abandon({upload_id:attempt,confirm:true})).status,409);
  assert.equal(sqlite.prepare("SELECT object_id FROM orna_external_pdf_locations WHERE user_id='owner'").get().object_id,'drive-file');
  assert.equal(sqlite.prepare("SELECT orna_storage_bytes n FROM user WHERE id='owner'").get().n,42);
 }finally{sqlite.close();}
});

test('external upload publication is atomically fenced by the authenticated device lease',async()=>{
 const {sqlite,db}=await setup();
 try{
  const device=crypto.randomUUID(),client='a'.repeat(32);
  sqlite.prepare("INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at,lease_expires_at,last_active_at) VALUES (?,'owner',?,'refresh-hash','access-hash',?,?,?,?)").run(device,client,now+3600000,now,now+3600000,now);
  const b={...base,deviceScope:'device:'+device,clientId:client};
  assert.equal(await reserveExternalUpload(db,b,now),true);
  assert.equal(await checkpointExternalUpload(db,b,{expectedVersion:1,offset:b.size},now),true);
  sqlite.exec("UPDATE orna_external_pdf_uploads SET source_hashed_bytes=size_bytes,source_checksum=checksum");
  sqlite.prepare('DELETE FROM orna_device_session WHERE id=?').run(device);
  assert.equal(await publishExternalPdf(db,b,{objectId:b.targetKey,version:'1',size:b.size,checksum:b.checksum},now),false);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM orna_external_pdf_locations').get().n,0);
 }finally{sqlite.close();}
});

test('external reader is bound to actual locator and immutable revision, not default storage',async()=>{
 const {externalPdfReadRequest}=await import('../src/products/orna/external-pdf-read-api.mjs');
 const {sqlite,db}=await setup();
 try{
  const device=crypto.randomUUID(),client='a'.repeat(32);
  sqlite.prepare("INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at,lease_expires_at,last_active_at) VALUES (?,'owner',?,'refresh-hash','access-hash',?,?,?,?)").run(device,client,now+3600000,now,now+3600000,now);
  assert.equal(await reserveExternalUpload(db,base,now),true);
  assert.equal(await checkpointExternalUpload(db,base,{expectedVersion:1,offset:base.size},now),true);
  sqlite.exec("UPDATE orna_external_pdf_uploads SET source_hashed_bytes=size_bytes,source_checksum=checksum");
  assert.equal(await publishExternalPdf(db,base,{objectId:base.targetKey,version:'revision-1',size:base.size,checksum},now),true);
  sqlite.exec("UPDATE orna_settings SET pdf_storage_provider='orna_cloud' WHERE user_id='owner'");
  const config={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:client,ORNA_GOOGLE_DRIVE_CLIENT_ID:'g',ORNA_GOOGLE_DRIVE_CLIENT_SECRET:'s',ORNA_STORAGE_KEY_VERSION:'v1',ORNA_STORAGE_KEYRING:JSON.stringify({v1:Buffer.alloc(32,9).toString('base64url')})};
  let binding,reads=0,changed=false;
  const adapter=({isCurrent})=>({stat:async id=>{assert.equal(id,base.targetKey);assert.ok(await isCurrent(1));return {id,size:base.size,revisionId:changed?'revision-2':'revision-1',sha256:checksum};},read:async(id,options)=>{
    reads++;assert.equal(id,base.targetKey);assert.equal(options.revisionId,'revision-1');assert.equal(options.sha256,checksum);assert.equal(options.start,1);assert.equal(options.end,3);
    assert.ok(await isCurrent(1));return new Response(new Uint8Array([1,2,3]),{status:206});
  }});
  const deps={registry:[{provider:'google_drive',available:true}],access:async()=>({accessToken:'secret',version:1,provider:'google_drive',expiresAt:now+3600000}),adapter,clock:()=>now};
  const opts={userId:'owner',key:record,scope:'device:'+device,issueTicket:async b=>{binding=b;return 'https://swordlab.dev/content?ticket=opaque';}};
  const req=(op,method,headers={},extra={},overrides={})=>externalPdfReadRequest(config,new Request('https://swordlab.dev/api/orna/v1/pdf/'+record+'/'+(op||''),{method,headers}),op,{...opts,...extra},{...deps,...overrides});
  const open=await req('open','POST');assert.equal(open.status,200,await open.clone().text());assert.ok(binding);assert.equal((await open.json()).url,'https://swordlab.dev/content?ticket=opaque');
  const direct=await req('open-direct','POST');assert.equal(direct.status,200);
  const {cache_version}=await direct.json();
  assert.match(cache_version,/^[A-Za-z0-9_-]{43}$/);
  assert.equal((await (await req('open-direct','POST')).json()).cache_version,cache_version);
  assert.equal(reads,0);
  assert.equal((await req('content','GET',{Range:'bytes=1-3'},{ticketBinding:'wrong'})).status,409);
  const range=await req('content','GET',{Range:'bytes=1-3'},{ticketBinding:binding});assert.equal(range.status,206);assert.equal(range.headers.get('content-range'),'bytes 1-3/'+base.size);assert.deepEqual([...new Uint8Array(await range.arrayBuffer())],[1,2,3]);
  const head=await req('content','HEAD',{}, {ticketBinding:binding});assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),String(base.size));assert.equal(reads,1);
  assert.equal((await req('content','GET',{Range:'bytes=999999-'})).status,416);
  changed=true;assert.equal((await req('open','POST')).status,409);
  const changedOpen=await req('open-direct','POST');
  assert.equal(changedOpen.status,409);
  assert.equal((await changedOpen.json()).cache_version,undefined);
  changed=false;
  sqlite.exec("UPDATE orna_storage_connections SET status='disconnected',encrypted_refresh_token=NULL,version=2 WHERE user_id='owner'");
  assert.equal((await req('content','GET',{Range:'bytes=1-3'},{ticketBinding:binding})).status,409);
  assert.equal(reads,1);
  sqlite.exec("DELETE FROM orna_device_session WHERE user_id='owner'");
  assert.equal((await req('content','GET')).status,401);
 }finally{sqlite.close();}
});

test('external locator never falls through to R2 and an old reader ticket cannot cross providers',async()=>{
 const {pdfRequest}=await import('../src/products/orna/pdf-storage.mjs');
 const {SignJWT}=await import('jose');
 const {digest}=await import('../src/shared/auth/extension.mjs');
 const {sqlite,db}=await setup();
 try{
  const device=crypto.randomUUID(),client='a'.repeat(32),token='a'.repeat(43),liveNow=Date.now();
  sqlite.prepare("INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at,lease_expires_at,last_active_at) VALUES (?,'owner',?,'refresh-hash',?,?,?,?,?)").run(device,client,await digest(token),liveNow+3600000,liveNow,liveNow+3600000,liveNow);
  assert.equal(await reserveExternalUpload(db,base,now),true);
  assert.equal(await checkpointExternalUpload(db,base,{expectedVersion:1,offset:base.size},now),true);
  sqlite.exec("UPDATE orna_external_pdf_uploads SET source_hashed_bytes=size_bytes,source_checksum=checksum");
  assert.equal(await publishExternalPdf(db,base,{objectId:base.targetKey,version:'revision-1',size:base.size,checksum},now),true);
  sqlite.prepare("UPDATE orna_admin_grants SET started_at=?,ends_at=? WHERE user_id='owner'").run(liveNow-1000,liveNow+3600000);
  sqlite.exec("UPDATE orna_settings SET pdf_storage_provider='orna_cloud' WHERE user_id='owner'");
  const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:client,BETTER_AUTH_SECRET:'test-secret-for-reader-tickets'};
  const path='https://swordlab.dev/api/orna/v1/pdf/'+record;
  const makeTicket=async external=>new SignJWT({key:record,session:'device:'+device,...(external?{external}:{})}).setProtectedHeader({alg:'HS256'})
    .setIssuer('swordlab-orna-pdf').setAudience('orna-pdf-reader').setSubject('owner').setIssuedAt().setExpirationTime('2h')
    .sign(new TextEncoder().encode('orna-pdf-read-v1:'+env.BETTER_AUTH_SECRET));
  const open=await pdfRequest(env,new Request(path+'/open',{method:'POST'}),record,'open',{id:'owner'},token);
  assert.equal(open.status,409);assert.equal((await open.json()).error,'pdf_provider_unavailable','disabled external provider, not missing R2 bucket');
  const oldTicket=await makeTicket();
  const old=await pdfRequest(env,new Request(path+'/content?ticket='+oldTicket),record,'content',null,null);
  assert.equal(old.status,409);assert.equal((await old.json()).error,'pdf_read_changed');
  const newTicket=await makeTicket(await digest('old-external-locator'));
  sqlite.exec("DELETE FROM orna_external_pdf_locations WHERE user_id='owner'");
  const moved=await pdfRequest(env,new Request(path+'/content?ticket='+newTicket),record,'content',null,null);
  assert.equal(moved.status,409);assert.equal((await moved.json()).error,'pdf_read_changed');

  // The signed ticket is authentic. Finish a clear and recreate the same
  // catalog key immediately before D1 resolves its current R2 pointer.
  const prepare=db.prepare;
  let recreated=false,served=false;
  db.prepare=query=>{
    if(!recreated&&query.includes('LEFT JOIN orna_pdf_locations')){
      recreated=true;
      const original=sqlite.prepare("SELECT * FROM orna_library WHERE user_id='owner' AND record_key=?").get(record);
      sqlite.prepare("DELETE FROM orna_library WHERE user_id='owner' AND record_key=?").run(record);
      sqlite.prepare("INSERT INTO orna_cloud_reset VALUES ('owner',1,0,?)").run(liveNow);
      sqlite.prepare("INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES ('owner',?,?,1,3,?,?)").run(record,original.payload,crypto.randomUUID(),liveNow);
      sqlite.prepare("INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES ('new-r2','owner',?,?)").run(record,liveNow);
      sqlite.prepare("INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES ('owner',?,'new-r2','paper.pdf')").run(record);
      sqlite.exec("UPDATE orna_pdf_objects SET committed=1,size_bytes=42 WHERE object_key='new-r2'");
    }
    return prepare(query);
  };
  env.ORNA_STORAGE={head:async()=>{served=true;return {size:42};},get:async()=>({body:new Uint8Array(42)})};
  const stale=await pdfRequest(env,new Request(path+'/content?ticket='+oldTicket),record,'content',null,null);
  assert.equal(recreated,true);
  assert.equal(stale.status,409);assert.equal((await stale.json()).error,'reading_reset_required');
  assert.equal(served,false);

 }finally{sqlite.close();}
});

test('source digest is computed independently and persists across overlapping retries',async()=>{
 const {advanceSourceHash}=await import('../src/products/orna/external-pdf-source-hash.mjs');
 const {createHash}=await import('node:crypto');
 const bytes=new TextEncoder().encode('%PDF-1.7\nindependent bytes\n%%EOF');
 const expected=createHash('sha256').update(bytes).digest('hex');
 const first=advanceSourceHash(null,0,0,bytes.subarray(0,17),bytes.length,expected);
 assert.equal(first.offset,17);assert.equal(first.checksum,null);
 const next=advanceSourceHash(first.state,17,12,bytes.subarray(12),bytes.length,expected);
 assert.equal(next.offset,bytes.length);assert.equal(next.checksum,expected);
 assert.throws(()=>advanceSourceHash(first.state,17,18,bytes.subarray(18),bytes.length,expected),/pdf_upload_offset_changed/);
 assert.throws(()=>advanceSourceHash(first.state,17,17,new Uint8Array(bytes.length-17),bytes.length,expected),/drive_integrity_mismatch/);
 assert.throws(()=>advanceSourceHash(first.state,16,16,bytes.subarray(16),bytes.length,expected),/pdf_source_hash_invalid/);
});

test('source hash survives lost provider response and rejects incorrect final bytes before transfer',async()=>{
 const {createDriveUploadService}=await import('../src/products/orna/external-pdf-upload-service.mjs');
 const {sqlite,db}=await setup();
 try{
  const ring={keys:{v1:Buffer.alloc(32,9).toString('base64url')},version:'v1'};
  let folder=false,offset=0,sends=0;
  const adapter={allocateId:async()=>folder?'drive-file':'folder-1',ensureFolder:async()=>{folder=true;},
    stat:async()=>{throw Error('drive_object_missing');},
    startUpload:async()=>({session:'private-session'}),
    queryUpload:async()=>({status:'incomplete',offset}),
    uploadChunk:async(s,start,bytes)=>{
      sends++;assert.equal(start,offset);offset+=bytes.length;
      if(sends===1)throw Error('drive_unavailable');
      return {status:'complete',file:{id:'drive-file',version:'3',revisionId:'revision-1',size:offset,sha256:checksum}};
    }};
  const input={...base,targetKey:undefined},bytes=new Uint8Array(262144);
  bytes.set(new TextEncoder().encode('%PDF-'));
  let service=createDriveUploadService({db,ring,adapter,clock:()=>now});
  await service.begin(input);
  await assert.rejects(service.step(input,0,bytes),/drive_unavailable/);
  const checkpoint=await readExternalUpload(db,'owner',record,attempt);
  assert.equal(checkpoint.acknowledged_bytes,0);assert.equal(checkpoint.source_hashed_bytes,262144);assert.ok(checkpoint.source_hash_state);
  service=createDriveUploadService({db,ring,adapter,clock:()=>now});
  assert.equal((await service.step(input,0,bytes)).offset,262144);
  assert.equal(sends,1);
  await assert.rejects(service.step(input,262144,new Uint8Array([1])),/drive_integrity_mismatch/);
  assert.equal(sends,1);
  assert.equal((await service.step(input,262144,new Uint8Array([0]))).status,'stored');
  assert.equal(sends,2);
 }finally{sqlite.close();}
});
