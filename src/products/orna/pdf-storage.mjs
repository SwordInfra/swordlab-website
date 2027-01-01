import {readingBatch,readingSnapshot} from './reading-reset.mjs';
import {expectedKey,libraryRequest} from './library.mjs';
import {externalPdfReadRequest,isExternalReadOperation} from './external-pdf-read-api.mjs';
import {ornaProductAccessAllowed,ornaActivationRequired} from './membership.mjs';
import {SignJWT,jwtVerify} from 'jose';
import {cloudAccess,cloudAccessCondition} from './cloud-retention.mjs';
import {effectivePlanSql,getEntitlements} from './billing.mjs';
import {storageCapacity,reservePdfPart,reservedManifest} from './storage-quota.mjs';
import {createR2PdfProvider} from './r2-pdf-provider.mjs';
import {digest,extensionSessionScope,extensionPrincipalByScope} from '../../shared/auth/extension.mjs';

const LIMIT=32*1024*1024; // single-request uploads
const PART_SIZE=8*1024*1024, MAX_BYTES=1024**3, MAX_PARTS=MAX_BYTES/PART_SIZE;
const STALE=60*60*1000;
const encoder=new TextEncoder();
const keyPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
const error=(status,code)=>json({error:code},status);
export function pdfFilename(title){
  const value=title.replace(/\.pdf$/i,'').replace(/[\/\\\x00-\x1f\x7f]/g,'_').trim().replace(/^\.+$/,'');
  let name='';
  for(const c of value){if(encoder.encode(name+c).length>240)break;name+=c;}
  return (name||'Untitled')+'.pdf';
}
async function access(db,user,key,resetVersion,allowExternal=false){
  const gate=cloudAccessCondition(user,Date.now());
  const row=await db.prepare(`SELECT s.sync_mode,s.pdf_storage_provider,s.store_online_pdfs,s.sync_local_pdfs,s.updated_at AS settings_version,l.payload,l.revision,l.mutation_id,COALESCE(NULLIF(l.pdf_generation,''),l.mutation_id) AS pdf_generation,
    r.clearing,CASE WHEN r.cleared_at IS NULL THEN 0 ELSE r.reset_version END AS reset_version,
    CASE WHEN p.provider='orna_cloud' THEN p.object_id END AS object_key,p.provider AS location_provider,p.filename,p.size_bytes FROM orna_settings s
    LEFT JOIN orna_cloud_reset r ON r.user_id=s.user_id
    LEFT JOIN orna_library l ON l.user_id=s.user_id AND l.record_key=?
    LEFT JOIN orna_pdf_locations p ON p.user_id=l.user_id AND p.record_key=l.record_key
    WHERE s.user_id=? AND (${gate.sql})`).bind(key,user,...gate.args).first();
  // Resolve the pointer and the account version in the same snapshot.
  // A recreated catalog key must never become visible to a pre-clear ticket.
  if(row?.clearing)return {failure:error(409,'clear_in_progress')};
  if(row&&row.reset_version!==resetVersion)return {failure:error(409,'reading_reset_required')};
  if(allowExternal&&row?.location_provider&&row.location_provider!=='orna_cloud')return {location_provider:row.location_provider};
  if(row?.sync_mode!=='orna_cloud'||(row.store_online_pdfs!==1&&row.sync_local_pdfs!==1))return {failure:error(409,'pdf_storage_inactive')};
  const consent=await db.prepare('SELECT consent_version FROM orna_library_state WHERE user_id=?').bind(user).first();
  if(!consent||row.payload===undefined)return {failure:error(403,'pdf_record_required')};
  if(!row.payload)return {failure:error(row.revision?404:403,'pdf_record_required')};
  const payload=JSON.parse(row.payload);
  if(payload.kind!=='record'||!['online_pdf','local_pdf'].includes(payload.source))return {failure:error(403,'pdf_record_required')};
  const {entitlements:{capabilities}}=await getEntitlements(db,user);
  if(!(payload.source==='local_pdf'?capabilities.local_pdf_storage:capabilities.online_pdf_storage))return {failure:error(403,'pdf_storage_not_entitled')};
  if((payload.source==='local_pdf'?row.sync_local_pdfs:row.store_online_pdfs)!==1)return {failure:error(409,'pdf_storage_inactive')};
  // A different provider's locator must never be interpreted as an R2 key.
  if(row.location_provider&&row.location_provider!=='orna_cloud')return {failure:error(409,'pdf_provider_unavailable')};
  return {...row,desired:pdfFilename(payload.title)};
}
const candidateKey=(user,key,name)=>encodeURIComponent(user)+'/'+key+'/'+crypto.randomUUID()+'/'+name;
async function removeObject(db,provider,key){
  // Only unreferenced objects are ever removed; object keys are never reused.
  const row=await db.prepare('SELECT object_key FROM orna_pdf_objects o WHERE o.object_key=? AND NOT EXISTS (SELECT 1 FROM orna_pdf_storage p WHERE p.object_key=o.object_key)').bind(key).first();
  if(!row)return;
  await provider.remove(key);
  await db.prepare('DELETE FROM orna_pdf_objects WHERE object_key=?').bind(key).run();
}
export async function collectPdfGarbage(db,bucket,user=null,now=Date.now()){
  if(!bucket)return;
  const provider=createR2PdfProvider({ORNA_STORAGE:bucket});
  // Repair missed tombstone cleanup, then collect unreferenced objects.
  await db.prepare(`DELETE FROM orna_pdf_storage WHERE (? IS NULL OR user_id=?)
    AND EXISTS (SELECT 1 FROM orna_library l WHERE l.user_id=orna_pdf_storage.user_id
      AND l.record_key=orna_pdf_storage.record_key AND l.payload IS NULL)`).bind(user,user).run();
  for(let batch=0;batch<(user?64:16);batch++){
    const result=await db.prepare(`SELECT o.object_key FROM orna_pdf_objects o
    LEFT JOIN orna_pdf_storage p ON p.object_key=o.object_key
    WHERE p.object_key IS NULL AND (o.committed=1 OR o.created_at<?)
    AND (? IS NULL OR o.user_id=?) ORDER BY o.created_at LIMIT 80`).bind(now-STALE,user,user).all();
    const keys=result.results.map(row=>row.object_key);
    if(!keys.length)return;
    // Superseded committed keys cannot become live again. Pending keys are
    // eligible only after the maximum in-flight grace period.
    await provider.remove(keys);
    await db.prepare('DELETE FROM orna_pdf_objects WHERE object_key IN ('+keys.map(()=>'?').join(',')+') AND NOT EXISTS (SELECT 1 FROM orna_pdf_storage p WHERE p.object_key=orna_pdf_objects.object_key)').bind(...keys).run();
    if(keys.length<80)return;
  }
}
async function trackObject(db,user,key,object,resetVersion){
  await readingBatch(db,user,resetVersion,[
    db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES (?,?,?,?)').bind(object,user,key,Date.now())
  ]);
}
async function stageObject(db,provider,user,key,filename,bytes,resetVersion,rename=false){
  const candidate=candidateKey(user,key,filename);
  await trackObject(db,user,key,candidate,resetVersion);
  try{
    // All single-request uploads reserve space before sending bytes to R2.
    if(!rename){
      const reserved=await reservePdfPart(db,user,key,candidate,0,bytes.byteLength,Date.now(),resetVersion);
      if(reserved!=='ok'){await removeObject(db,provider,candidate);return reserved==='quota'?'quota':false;}
    }
    const object=await provider.write(candidate,bytes);
    if(!rename&&object.size!==bytes.byteLength)throw Error('short_upload');
    return {candidate,size:object.size};
  }catch(error){
    // A lost D1 response may have committed; never delete a live pointer.
    await removeObject(db,provider,candidate).catch(()=>{});
    throw error;
  }
}
async function replaceObject(db,provider,user,key,row,bytes,resetVersion,rename=false){
  const staged=await stageObject(db,provider,user,key,row.desired,bytes,resetVersion,rename);
  if(!staged||staged==='quota')return staged;
  try{
    return await commitObject(db,provider,user,key,row,staged.candidate,staged.size,resetVersion,null,rename);
  }catch(error){
    await removeObject(db,provider,staged.candidate).catch(()=>{});
    throw error;
  }
}
async function commitObject(db,provider,user,key,row,candidate,size,resetVersion,generation=null,rename=false){
  // Legacy copy/rename uses catalog revision; direct uploads use PDF generation.
  // Both compare the prior pointer and current storage settings.
  // A stale upload or rename cannot replace a newer file or resurrect a deletion.
  const now=Date.now();
  // Use the shared transactional plan resolver so complimentary grants,
  // paid periods, pending downgrades and trials match the request-time check.
  const entitlement=`AND (${effectivePlanSql}) IN (
    'pro', CASE WHEN json_extract(l.payload,'$.source')='online_pdf' THEN 'plus' ELSE 'pro' END
  )`;
  const entitlementArgs=[user,now];
  const gate=cloudAccessCondition(user,now);
  const capacity=storageCapacity(user,now,size-(row.size_bytes??0),candidate);
  const journalFence=' AND upload_closed=0 AND created_at>?';
  const [checked,write]=await readingBatch(db,user,resetVersion,[
    db.prepare('SELECT ('+capacity.sql+') AS allowed').bind(...capacity.args),
    db.prepare(`INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename)
      SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM orna_library l JOIN orna_settings s ON s.user_id=l.user_id
        WHERE l.user_id=? AND l.record_key=?
        AND ((? IS NULL AND l.revision=? AND l.mutation_id=?) OR COALESCE(NULLIF(l.pdf_generation,''),l.mutation_id)=?)
        AND s.updated_at=? AND (s.pdf_storage_provider='orna_cloud' OR ?=1) AND l.payload IS NOT NULL
        AND s.sync_mode='orna_cloud' AND ((json_extract(l.payload,'$.source')='online_pdf' AND s.store_online_pdfs=1)
          OR (json_extract(l.payload,'$.source')='local_pdf' AND s.sync_local_pdfs=1)) ${entitlement})
      AND (${gate.sql}) AND (${capacity.sql})
      AND EXISTS (SELECT 1 FROM orna_pdf_objects WHERE object_key=? AND user_id=? AND record_key=? AND committed=0${journalFence})
      AND ((? IS NULL AND NOT EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND record_key=?))
        OR EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND record_key=? AND object_key=?))
      ON CONFLICT(user_id,record_key) DO UPDATE SET object_key=excluded.object_key,filename=excluded.filename
      WHERE orna_pdf_storage.object_key=?`).bind(user,key,candidate,row.desired,user,key,generation,row.revision,row.mutation_id,generation,row.settings_version,Number(rename),...entitlementArgs,...gate.args,...capacity.args,candidate,user,key,now-STALE,row.object_key??null,user,key,user,key,row.object_key??null,row.object_key??null),
    db.prepare('UPDATE orna_pdf_objects SET committed=1,size_bytes=? WHERE object_key=? AND EXISTS (SELECT 1 FROM orna_pdf_storage WHERE object_key=?)').bind(size,candidate,candidate),
    // Publish the immutable file pointer like metadata. Do not alter catalog
    // CAS revision or publish a rejected upload. All steps share one batch.
    db.prepare(`UPDATE orna_library_state SET sequence=sequence+1 WHERE user_id=?
      AND EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND record_key=? AND object_key=?)`)
      .bind(user,user,key,candidate),
    db.prepare(`UPDATE orna_library SET sequence=(SELECT sequence FROM orna_library_state WHERE user_id=?)
      WHERE user_id=? AND record_key=?
      AND EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND record_key=? AND object_key=?)`)
      .bind(user,user,key,user,key,candidate)
  ]);
  if(write.meta.changes!==1){await removeObject(db,provider,candidate);return checked.results[0]?.allowed===0?'quota':false;}
  if(row.object_key)await removeObject(db,provider,row.object_key).catch(()=>{});
  return true;
}

const uploadSecret=secret=>encoder.encode('orna-pdf-upload-v1:'+secret);
async function uploadInput(request){
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return null;
  const reader=request.body?.getReader();if(!reader)return null;
  let text='',length=0;const decoder=new TextDecoder();
  try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>65536)return null;text+=decoder.decode(value,{stream:true});}
    return JSON.parse(text+decoder.decode());
  }catch{return null;}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function uploadSession(env,raw,user,key,token){
  if(typeof raw!=='string'||raw.length>8192||!token)return null;
  try{
    const {payload:p}=await jwtVerify(raw,uploadSecret(env.BETTER_AUTH_SECRET),{algorithms:['HS256'],issuer:'swordlab-orna-upload',audience:'orna-r2-upload'});
    const scope=await extensionSessionScope(env.AUTH_DB,token,env.ORNA_CRX_EXTENSION_ID);
    if(!scope||p.sub!==user||p.key!==key||p.auth!==scope||typeof p.object!=='string'||typeof p.uploadId!=='string')return null;
    return p;
  }catch{return null;}
}
async function directUpload(env,request,user,key,token,op,resetVersion){
  const db=env.AUTH_DB,provider=createR2PdfProvider(env);
  if(request.method!=='POST'||!token)return error(405,'method_not_allowed');
  const input=await uploadInput(request);if(!input||typeof input!=='object'||Array.isArray(input))return error(400,'invalid_request');
  if(op==='upload-start'){
    const scope=await extensionSessionScope(db,token,env.ORNA_CRX_EXTENSION_ID);if(!scope)return error(401,'sign_in_required');
    if(!provider.signingReady)return error(503,'direct_upload_unconfigured');
    const row=await reconcile(db,provider,user,key,resetVersion);if(row.failure)return row.failure;
    if(row.object_key&&await provider.stat(row.object_key))return json({status:'stored'});
    if(row.pdf_storage_provider!=='orna_cloud')return error(409,'pdf_provider_unavailable');
    const object=candidateKey(user,key,row.desired);
    await trackObject(db,user,key,object,resetVersion);
    try{
      const upload=await provider.startMultipart(object);
      const session=await new SignJWT({key,object,uploadId:upload.uploadId,auth:scope,generation:row.pdf_generation,settings:row.settings_version,previous:row.object_key??null})
        .setProtectedHeader({alg:'HS256'}).setIssuer('swordlab-orna-upload').setAudience('orna-r2-upload').setSubject(user).setIssuedAt().setExpirationTime('45m').sign(uploadSecret(env.BETTER_AUTH_SECRET));
      return json({session,partSize:PART_SIZE,maxBytes:MAX_BYTES});
    }catch(e){await removeObject(db,provider,object).catch(()=>{});throw e;}
  }
  const session=await uploadSession(env,input.session,user,key,token);
  if(!session)return error(403,'invalid_upload_session');
  const upload=provider.resumeMultipart(session.object,session.uploadId);
  if(op==='upload-abort'){
    // Fence new signing/commit only after R2 confirms abort. An uncertain
    // completion retains the journal and capacity until normal GC.
    try{
      await upload.abort();
      await db.prepare('UPDATE orna_pdf_objects SET upload_closed=1 WHERE object_key=? AND user_id=? AND committed=0').bind(session.object,user).run();
    }catch{/* completed or uncertain; GC retains safety */}
    return json({status:'aborted'});
  }
  const row=await access(db,user,key,resetVersion);if(row.failure)return row.failure;
  if(row.object_key&&row.filename===row.desired&&await provider.stat(row.object_key))return json({status:'stored'});
  if(row.pdf_storage_provider!=='orna_cloud')return error(409,'pdf_provider_unavailable');
  if(!session.generation||row.pdf_generation!==session.generation||row.settings_version!==session.settings||(row.object_key??null)!==session.previous)return error(409,'pdf_retry');
  const journal=await db.prepare('SELECT object_key FROM orna_pdf_objects WHERE object_key=? AND user_id=? AND record_key=? AND committed=0').bind(session.object,user,key).first();
  if(!journal)return error(409,'upload_expired');
  if(op==='upload-part'){
    const {partNumber,size}=input;
    if(!Number.isInteger(partNumber)||partNumber<1||partNumber>MAX_PARTS||!Number.isInteger(size)||size<1||size>PART_SIZE)return error(400,'invalid_part');
    if(!provider.signingReady)return error(503,'direct_upload_unconfigured');
    const reserved=await reservePdfPart(db,user,key,session.object,partNumber,size,Date.now(),resetVersion);
    if(reserved!=='ok')return error(409,reserved==='quota'?'storage_quota_exceeded':reserved==='invalid'?'part_size_changed':'upload_expired');
    return json({url:await provider.signPart(session.object,session.uploadId,partNumber,size)});
  }
  if(op!=='upload-complete')return error(404,'not_found');
  const {parts,size}=input;
  if(!Number.isSafeInteger(size)||size<5||size>MAX_BYTES||!Array.isArray(parts)||parts.length!==Math.ceil(size/PART_SIZE)||parts.some((p,i)=>p?.partNumber!==i+1||typeof p.etag!=='string'||!/^"?[A-Za-z0-9_-]{1,256}"?$/.test(p.etag)))return error(400,'invalid_parts');
  if(!await reservedManifest(db,session.object,size,PART_SIZE))return error(409,'upload_reservation_required');
  try{
    // R2 validates the ETags and multipart shape; verify the actual length and
    // PDF magic before publishing the immutable object via the catalog CAS.
    const object=await upload.complete(parts.map(p=>({partNumber:p.partNumber,etag:p.etag.replace(/^"|"$/g,'')})));
    const prefix=object.size===size?await provider.read(session.object,{range:{offset:0,length:5}}):null;
    if(!prefix||await prefix.text()!=='%PDF-'){await removeObject(db,provider,session.object);return error(400,'invalid_pdf');}
    const committed=await commitObject(db,provider,user,key,row,session.object,object.size,resetVersion,session.generation);
    if(committed!==true)return error(409,committed==='quota'?'storage_quota_exceeded':'pdf_retry');
    return json({status:'stored'});
  }catch(e){
    // On an uncertain completion, keep the candidate for the journal/GC;
    // never delete a candidate another completion might be publishing.
    const live=await access(db,user,key,resetVersion);
    if(live.object_key===session.object)return json({status:'stored'});
    throw e;
  }
}
async function reconcile(db,provider,user,key,resetVersion,initialRow=null){
  const row=initialRow??await access(db,user,key,resetVersion);
  if(row.failure||!row.object_key)return row;
  if(row.filename!==row.desired){
    const old=await provider.read(row.object_key);
    if(old)await replaceObject(db,provider,user,key,row,old.body,resetVersion,true);
    return access(db,user,key,resetVersion);
  }
  return row;
}
export async function onPdfLibraryMutation(db,bucket,user,results,resetVersion=0){
  const gate=cloudAccessCondition(user,Date.now());
  if(!bucket)return;
  const provider=createR2PdfProvider({ORNA_STORAGE:bucket});
  for(const result of results){
    if(result.status!=='applied')continue;
    if(result.record?.payload===null){
      await db.prepare(`DELETE FROM orna_pdf_storage WHERE user_id=? AND record_key=?
        AND EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND record_key=? AND payload IS NULL) AND (${gate.sql})`).bind(user,result.key,user,result.key,...gate.args).run();
    }else if(['online_pdf','local_pdf'].includes(result.record?.payload?.source)){
      await reconcile(db,provider,user,result.key,resetVersion).catch(()=>{});
    }
  }
  await collectPdfGarbage(db,bucket,user);
}
// A deterministic UUID-shaped local_id lets multiple devices race to add the
// same bytes without introducing a separate index or exposing a device path.
// The catalog key also includes the account and source, just like desktop.
async function localSource(request,bytes){
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const content_hash=btoa(String.fromCharCode(...hash)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
  hash[6]=(hash[6]&15)|64;
  hash[8]=(hash[8]&63)|128;
  const hex=Array.from(hash.subarray(0,16),n=>n.toString(16).padStart(2,'0')).join('');
  const local_id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  const title=decodeURIComponent(request.headers.get('X-Orna-Title')||'Untitled PDF');
  return {source:'local_pdf',url:null,local_id,content_hash,title,created_at:Number(request.headers.get('X-Orna-Record-Created-At'))};
}

// PUT can either attach bytes to an existing record or create the record
// together with its original. Both use the same bounded upload and journal.
async function createPdf(env,provider,request,id,key,resetVersion,writeSession){
  const db=env.AUTH_DB;
  const prefs=await db.prepare(`SELECT (${effectivePlanSql}) AS plan,sync_local_pdfs,pdf_storage_provider,updated_at
    FROM orna_settings WHERE user_id=?`).bind(id,Date.now(),id).first();
  if(prefs?.plan!=='pro')return error(403,'pdf_storage_not_entitled');
  if(!prefs.sync_local_pdfs)return error(409,'pdf_storage_inactive');
  if(prefs.pdf_storage_provider!=='orna_cloud')return error(409,'pdf_provider_unavailable');
  if(!env.ORNA_STORAGE)return error(503,'pdf_storage_unavailable');
  const bytes=await readPdf(request,error(413,'pdf_too_large'));
  if(bytes instanceof Response)return bytes;
  if(!bytes)return error(400,'invalid_pdf');
  let source;
  try{source=await localSource(request,bytes);}catch{return error(400,'invalid_request');}
  const payload={kind:'record',...source,category_id:request.headers.get('X-Orna-Category-ID'),reading_status:'unread'};
  if(!Number.isSafeInteger(payload.created_at)||payload.created_at<=0||!payload.title.trim()||
    payload.title.length>1024||await expectedKey(id,payload)!==key)return error(400,'invalid_request');
  const [prior]=await readingSnapshot(db,id,resetVersion,[
    db.prepare('SELECT 1 FROM orna_library WHERE user_id=? AND record_key=? AND payload IS NOT NULL').bind(id,key)
  ]);
  if(prior.results.length)return json({status:'stored',key,created:false});
  const filename=pdfFilename(payload.title);
  const pending=await stageObject(db,provider,id,key,filename,bytes,resetVersion);
  if(!pending||pending==='quota')return error(409,pending==='quota'?'storage_quota_exceeded':'pdf_retry');
  const {candidate,size}=pending;
  try{
    const now=Date.now(),mutation_id=crypto.randomUUID();
    const staged={key,space:storageCapacity(id,now,size,candidate),
      live:{sql:`(${effectivePlanSql})='pro'
        AND EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND updated_at=?
          AND sync_local_pdfs=1 AND pdf_storage_provider='orna_cloud')
        AND EXISTS (SELECT 1 FROM orna_pdf_objects WHERE object_key=? AND user_id=? AND record_key=?
          AND committed=0 AND upload_closed=0 AND created_at>?)`,
        args:[id,now,id,prefs.updated_at,candidate,id,key,now-STALE]},
      // Only this server-generated mutation can publish the staged object.
      commit:[
        db.prepare(`INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename)
          SELECT user_id,record_key,?,? FROM orna_library WHERE user_id=? AND record_key=? AND mutation_id=?`)
          .bind(candidate,filename,id,key,mutation_id),
        db.prepare(`UPDATE orna_pdf_objects SET committed=1,size_bytes=? WHERE object_key=?
          AND EXISTS (SELECT 1 FROM orna_pdf_storage WHERE object_key=?)`).bind(size,candidate,candidate)
      ]};
    const changes=[{key,payload,base_revision:0,mutation_id}];
    const response=await libraryRequest(db,id,'push',{changes},now,{resetVersion,writeSession,staged,
      categoryName:request.headers.get('X-Orna-Category-Name')});
    if(!response.ok)return response;
    const {results:[{status}]}=await response.json();
    if(status==='quota')return error(409,'record_quota_exceeded');
    return json({status:'stored',key,created:status==='applied'});
  }finally{
    // A concurrent add or lost acknowledgement must never remove a live file.
    await removeObject(db,provider,candidate).catch(()=>{});
  }
}

async function readPdf(request,oversized=null){
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/pdf')return null;
  if(Number(request.headers.get('content-length'))>LIMIT)return oversized;
  const reader=request.body?.getReader();if(!reader)return null;
  const chunks=[];let length=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>LIMIT)return oversized;chunks.push(value);}
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  if(length<5||String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-')return null;
  return bytes;
}
const ticketKey=secret=>encoder.encode('orna-pdf-read-v1:'+secret);
async function ticketUser(env,request,key){
  const ticket=new URL(request.url).searchParams.get('ticket');
  if(!ticket||ticket.length>2048)return null;
  try{
    const {payload}=await jwtVerify(ticket,ticketKey(env.BETTER_AUTH_SECRET),{algorithms:['HS256'],issuer:'swordlab-orna-pdf',audience:'orna-pdf-reader'});
    if(payload.key!==key||typeof payload.session!=='string')return null;
    const user=await extensionPrincipalByScope(env.AUTH_DB,payload.session,env.ORNA_CRX_EXTENSION_ID,Date.now());
    if(payload.external!==undefined&&(typeof payload.external!=='string'||!keyPattern.test(payload.external)))return null;
    return user?.id===payload.sub?{...user,pdfTicketScope:payload.session,pdfTicketVersion:payload.resetVersion??0,pdfTicketBinding:payload.external??null}:null;
  }catch{return null;}
}
function parseRange(raw,size){
  if(!raw)return null;
  const match=/^bytes=(\d*)-(\d*)$/.exec(raw);
  if(!match||!match[1]&&!match[2]||size===0)return false;
  const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));
  const end=match[1]&&match[2]?Math.min(size-1,Number(match[2])):size-1;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||start>end)return false;
  return {offset:start,length:end-start+1};
}
async function content(provider,row,request){
  if(!row.object_key)return error(404,'pdf_missing');
  const head=await provider.stat(row.object_key);if(!head)return error(404,'pdf_missing');
  const headers=new Headers({'Content-Type':'application/pdf','Content-Disposition':"inline; filename*=UTF-8''"+encodeURIComponent(row.desired).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)), 'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes','X-Robots-Tag':'noindex, nofollow'});
  const range=parseRange(request.headers.get('range'),head.size);
  if(range===false){headers.set('Content-Range','bytes */'+head.size);return new Response(null,{status:416,headers});}
  headers.set('Content-Length',String(range?.length??head.size));
  if(range)headers.set('Content-Range',`bytes ${range.offset}-${range.offset+range.length-1}/${head.size}`);
  if(request.method==='HEAD')return new Response(null,{status:range?206:200,headers});
  const object=await provider.read(row.object_key,range?{range}:undefined);
  if(!object)return error(404,'pdf_missing');
  return new Response(object.body,{status:range?206:200,headers});
}
export async function pdfRequest(env,request,key,op,user,token,resetVersion=0,writeSession=null){
  if(!keyPattern.test(key))return error(404,'not_found');
  const method=request.method;
  if(op==='content'&&!user){
    user=await ticketUser(env,request,key);
    if(user&&!await ornaProductAccessAllowed(env,user.id))return json(ornaActivationRequired,403);
    if(user)resetVersion=user.pdfTicketVersion;
  }
  if(!user)return error(401,'sign_in_required');
  const db=env.AUTH_DB,provider=createR2PdfProvider(env);
  if(op!=='upload-abort'){
    const gate=await cloudAccess(db,user.id);
    if(!gate.allowed)return error(409,'sync_mode_inactive');
  }
  if(writeSession&&method==='PUT'&&!op)return createPdf(env,provider,request,user.id,key,resetVersion,writeSession);
  let readRow;
  if(isExternalReadOperation(op)){
    readRow=await access(db,user.id,key,resetVersion,true);
    if(readRow.failure)return readRow.failure;
    const external=readRow.location_provider&&readRow.location_provider!=='orna_cloud';
    if(user.pdfTicketBinding!==undefined&&(!external&&user.pdfTicketBinding!==null||external&&user.pdfTicketBinding===null))return error(409,'pdf_read_changed');
    if(external){
      if(!op&&method==='PUT')return error(409,'pdf_upload_changed');
      const scope=user.pdfTicketScope??await extensionSessionScope(db,token,env.ORNA_CRX_EXTENSION_ID);
      const issueTicket=async binding=>{
        const ticket=await new SignJWT({key,resetVersion,session:scope,external:binding}).setProtectedHeader({alg:'HS256'})
          .setIssuer('swordlab-orna-pdf').setAudience('orna-pdf-reader').setSubject(user.id).setIssuedAt().setExpirationTime('2h').sign(ticketKey(env.BETTER_AUTH_SECRET));
        const url=new URL('/api/orna/v1/pdf/'+key+'/content',request.url);url.searchParams.set('ticket',ticket);
        return url.href;
      };
      return externalPdfReadRequest(env,request,op,{userId:user.id,key,scope,resetVersion,ticketBinding:user.pdfTicketBinding??undefined,issueTicket});
    }
  }
  if(!env.ORNA_STORAGE)return error(503,'pdf_storage_unavailable');
  if(['upload-start','upload-part','upload-complete','upload-abort'].includes(op))return directUpload(env,request,user.id,key,token,op,resetVersion);
  if(op==='content'){
    if(!['GET','HEAD'].includes(method))return error(405,'method_not_allowed');
    const row=readRow??await access(db,user.id,key,resetVersion);
    return row.failure||content(provider,row,request);
  }
  if(op==='open-direct'){
    if(method!=='POST'||!token)return error(405,'method_not_allowed');
    const row=readRow??await access(db,user.id,key,resetVersion);if(row.failure)return row.failure;
    const object=row.object_key&&await provider.stat(row.object_key);
    if(!object)return error(404,'pdf_missing');
    if(!provider.signingReady)return error(503,'direct_upload_unconfigured');
    const cache_version=object.version?await digest(JSON.stringify(['orna-r2-reader-v1',row.object_key,object.version])):undefined;
    return json({url:await provider.signRead(row.object_key),cache_version});
  }
  if(op==='open'){
    if(method!=='POST'||!token)return error(405,'method_not_allowed');
    const row=readRow??await access(db,user.id,key,resetVersion);
    if(row.failure)return row.failure;
    if(!row.object_key||!await provider.stat(row.object_key))return error(404,'pdf_missing');
    const scope=await extensionSessionScope(db,token,env.ORNA_CRX_EXTENSION_ID);if(!scope)return error(401,'sign_in_required');
    const ticket=await new SignJWT({key,resetVersion,session:scope}).setProtectedHeader({alg:'HS256'})
      .setIssuer('swordlab-orna-pdf').setAudience('orna-pdf-reader').setSubject(user.id).setIssuedAt().setExpirationTime('2h').sign(ticketKey(env.BETTER_AUTH_SECRET));
    const url=new URL('/api/orna/v1/pdf/'+key+'/content',request.url);url.searchParams.set('ticket',ticket);
    return json({url:url.href});
  }
  if(op)return error(404,'not_found');
  if(!['GET','PUT'].includes(method))return error(405,'method_not_allowed');
  let row=await reconcile(db,provider,user.id,key,resetVersion,readRow);if(row.failure)return row.failure;
  if(row.object_key&&await provider.stat(row.object_key)){
    if(row.filename!==row.desired)return error(409,'pdf_rename_pending');
    return json({status:'stored'});
  }
  if(row.pdf_storage_provider!=='orna_cloud')return error(409,'pdf_provider_unavailable');
  if(method==='GET')return json({status:'missing'});
  const bytes=await readPdf(request);if(!bytes)return error(400,'invalid_pdf');
  const stored=await replaceObject(db,provider,user.id,key,row,bytes,resetVersion);
  if(stored==='quota')return error(409,'storage_quota_exceeded');
  if(!stored){
    row=await access(db,user.id,key,resetVersion);if(row.failure)return row.failure;
    if(!row.object_key||!await provider.stat(row.object_key))return error(409,'pdf_retry');
  }
  return json({status:'stored'});
}
