import test from 'node:test';
import assert from 'node:assert/strict';
import {createGoogleDrivePdfProvider,verifyDriveUpload} from '../src/products/orna/google-drive-pdf-provider.mjs';
const connectionId='a'.repeat(43),fileId='file-id',folderId='folder-id',sha256='a'.repeat(64),size=262145;
const session='https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=opaque';
const file={id:fileId,name:'paper.pdf',mimeType:'application/pdf',size:String(size),sha256Checksum:sha256,headRevisionId:'revision-1',version:'3',trashed:false,appProperties:{orna_connection:connectionId,orna_kind:'pdf'}};
function fixture(responses){
 const calls=[];let valid=true;
 const provider=createGoogleDrivePdfProvider({connectionId,getAccess:async()=>({accessToken:'secret',version:1}),isCurrent:async version=>valid&&version===1,
 fetcher:async(url,options)=>{calls.push([String(url),options]);const next=responses.shift();assert.ok(next,'unexpected request');return typeof next==='function'?next(url,options):next;}});
 return {provider,calls,revoke(){valid=false;}};
}
test('pre-generated IDs and visible folder creation are idempotent and account-bound',async()=>{
 const folder={id:folderId,name:'Orna',mimeType:'application/vnd.google-apps.folder',trashed:false,appProperties:{orna_connection:connectionId,orna_kind:'folder'}};
 const f=fixture([Response.json({ids:[folderId]}),Response.json({}, {status:409}),Response.json(folder)]);
 assert.equal(await f.provider.allocateId(),folderId);
 assert.equal((await f.provider.ensureFolder(folderId)).id,folderId);
 const [url,opts]=f.calls[1];assert.match(url,/drive\/v3\/files\?/);assert.deepEqual(JSON.parse(opts.body),{id:folderId,name:'Orna',mimeType:folder.mimeType,appProperties:folder.appProperties});
 assert.ok(f.calls.every(([,o])=>o.redirect==='error'&&new Headers(o.headers).get('Authorization')==='Bearer secret'));
 const foreign=fixture([Response.json({...folder,appProperties:{orna_connection:'b'.repeat(43),orna_kind:'folder'}})]);
 await assert.rejects(foreign.provider.ensureFolder(folderId),/drive_object_mismatch/);
});
test('resumable upload reconciles exact provider offset and verifies immutable ID, size and SHA256',async()=>{
 const f=fixture([new Response(null,{status:200,headers:{Location:session}}),
  new Response(null,{status:308,headers:{Range:'bytes=0-262143'}}),
  new Response(null,{status:308,headers:{Range:'bytes=0-262143'}}),Response.json(file)]);
 const started=await f.provider.startUpload({fileId,folderId,filename:'paper.pdf',size});
 assert.equal(started.session,session);
 assert.equal(JSON.parse(f.calls[0][1].body).id,fileId);
 assert.equal(new URL(f.calls[0][0]).searchParams.get('keepRevisionForever'),'true');
 assert.equal((await f.provider.uploadChunk(started,0,new Uint8Array(262144))).offset,262144);
 assert.equal(f.calls[1][1].headers.get('Content-Range'),'bytes 0-262143/262145');
 assert.equal(f.calls[1][1].redirect,'manual');
 assert.equal((await f.provider.queryUpload(started)).offset,262144);
 assert.equal(f.calls[2][1].headers.get('Content-Range'),'bytes */262145');
 const done=await f.provider.uploadChunk(started,262144,new Uint8Array(1));
 assert.equal(done.status,'complete');
 assert.equal(verifyDriveUpload(done.file,{fileId,size,sha256}).id,fileId);
 assert.throws(()=>verifyDriveUpload(done.file,{fileId,size,sha256:'b'.repeat(64)}),/drive_integrity_mismatch/);
 assert.throws(()=>verifyDriveUpload(done.file,{fileId,size:size+1,sha256}),/drive_integrity_mismatch/);
});
test('ambiguous or expired session can recover by pre-generated file ID; malformed URLs and chunks fail closed',async()=>{
 const f=fixture([new Response(null,{status:404}),Response.json(file)]);
 const state={session,fileId,size};
 assert.equal((await f.provider.queryUpload(state)).status,'expired');
 assert.equal((await f.provider.stat(fileId)).id,fileId);
 await assert.rejects(f.provider.queryUpload({...state,session:'https://www.googleapis.com.evil.test/upload/drive/v3/files?upload_id=x'}),/drive_session_invalid/);
 await assert.rejects(f.provider.uploadChunk(state,0,new Uint8Array(1)),/drive_chunk_invalid/);
 assert.equal(f.calls.length,2);
 const partial=fixture([new Response(null,{status:308,headers:{Range:'bytes=0-999999'}})]);
 await assert.rejects(partial.provider.queryUpload(state),/drive_response_invalid/);
});
test('range read validates exact status, headers, object identity and version fence; streams bytes',async()=>{
 const f=fixture([Response.json(file),new Response(new Uint8Array([1,2,3]),{status:206,headers:{'Content-Range':'bytes 1-3/262145','Content-Length':'3','Content-Type':'application/pdf'}})]);
 const response=await f.provider.read(fileId,{start:1,end:3,size,revisionId:'revision-1',sha256});
 assert.equal(response.status,206);
 assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[1,2,3]);
 assert.equal(f.calls[1][1].headers.get('Range'),'bytes=1-3');
 assert.equal(new URL(f.calls[1][0]).pathname,'/drive/v3/files/file-id/revisions/revision-1');
 const wrong=fixture([Response.json(file),new Response('bad',{status:200,headers:{'Content-Length':'3'}})]);
 await assert.rejects(wrong.provider.read(fileId,{start:1,end:3,size,revisionId:'revision-1',sha256}),/drive_response_invalid/);
 const stale=fixture([Response.json({...file,headRevisionId:'revision-2',version:'4'})]);
 await assert.rejects(stale.provider.read(fileId,{start:1,end:3,size,revisionId:'revision-1',sha256}),/drive_object_changed/);
 const revoked=fixture([()=>{revoked.revoke();return Response.json(file);}]);
 await assert.rejects(revoked.provider.stat(fileId),/storage_connection_changed/);
});
test('provider errors are sanitized, missing files distinct from auth, quota and rate limits',async()=>{
 for(const [status,reason,code] of [[404,'notFound','drive_object_missing'],[401,'authError','storage_authorization_required'],[403,'storageQuotaExceeded','drive_quota_exceeded'],[403,'userRateLimitExceeded','drive_rate_limited'],[429,'rateLimitExceeded','drive_rate_limited'],[503,'backendError','drive_unavailable']]){
  const f=fixture([Response.json({error:{message:'private information',errors:[{reason}]}},{status})]);
  await assert.rejects(f.provider.stat(fileId),e=>e.message===code);
 }
});

test('interrupted upload resumes from actual offset, not attempted chunk size, and never follows redirects',async()=>{
 const state={session,fileId,size};
 const f=fixture([()=>{throw Error('private-network-error');},new Response(null,{status:308,headers:{Range:'bytes=0-127'}}),
  new Response(null,{status:302,headers:{Location:'https://untrusted.test/'}})]);
 await assert.rejects(f.provider.uploadChunk(state,0,new Uint8Array(262144)),/drive_unavailable/);
 assert.deepEqual(await f.provider.queryUpload(state),{status:'incomplete',offset:128});
 await assert.rejects(f.provider.queryUpload(state),/drive_unavailable/);
 assert.equal(f.calls.length,3);
 const premature=fixture([Response.json(file)]);
 await assert.rejects(premature.provider.uploadChunk(state,0,new Uint8Array(262144)),/drive_integrity_mismatch/);
 const empty=fixture([new Response(null,{status:308})]);
 assert.deepEqual(await empty.provider.queryUpload(state),{status:'incomplete',offset:0});
});
test('download stream rejects truncated or oversized bodies, not just incorrect declared length',async()=>{
 for(const bytes of [[1,2],[1,2,3,4]]){
  const f=fixture([Response.json(file),new Response(new Uint8Array(bytes),{status:206,headers:{'Content-Range':'bytes 1-3/262145','Content-Length':'3'}})]);
  const response=await f.provider.read(fileId,{start:1,end:3,size,revisionId:'revision-1',sha256});
  await assert.rejects(response.arrayBuffer(),/drive_response_invalid/);
 }
});
test('checksum unavailable or mismatched object cannot be published as verified',async()=>{
 const f=fixture([Response.json({...file,sha256Checksum:undefined}),Response.json({...file,id:'different'})]);
 const meta=await f.provider.stat(fileId);
 assert.equal(meta.sha256,null);
 assert.throws(()=>verifyDriveUpload(meta,{fileId,size,sha256}),/drive_integrity_mismatch/);
 await assert.rejects(f.provider.stat(fileId),/drive_object_mismatch/);
});

test('reads use immutable revisions, allow metadata-only changes, reject digest changes and missing revision IDs',async()=>{
 const f=fixture([Response.json({...file,version:'9',name:'renamed.pdf'}),new Response(new Uint8Array([1,2,3]),{status:206,headers:{'Content-Range':'bytes 0-2/262145','Content-Length':'3'}})]);
 assert.equal((await f.provider.read(fileId,{start:0,end:2,size,revisionId:'revision-1',sha256})).status,206);
 assert.match(f.calls[1][0],/revisions\/revision-1\?alt=media/);
 const changed=fixture([Response.json({...file,sha256Checksum:'b'.repeat(64)})]);
 await assert.rejects(changed.provider.read(fileId,{start:0,end:2,size,revisionId:'revision-1',sha256}),/drive_object_changed/);
 const missing=fixture([Response.json({...file,headRevisionId:undefined})]);
 await assert.rejects(missing.provider.stat(fileId),/drive_response_invalid/);
});
