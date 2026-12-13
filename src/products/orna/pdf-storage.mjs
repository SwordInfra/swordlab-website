import {ornaProductAccessAllowed,ornaActivationRequired} from './membership.mjs';
import {SignJWT,jwtVerify} from 'jose';
import {cloudAccess} from './cloud-retention.mjs';
import {resetAllowed,syncCondition,validResetVersion} from './cloud-reset.mjs';
import {cloudEntitlementsEnabled,effectivePlanSql,getEntitlements} from './billing.mjs';
import {storageCapacity,reservePdfPart,reservedManifest} from './storage-quota.mjs';
import {AwsClient} from 'aws4fetch';
import {extensionSessionScope,extensionPrincipalByScope} from '../../shared/auth/extension.mjs';

const LIMIT=32*1024*1024; // legacy clients only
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
async function access(db,user,key,commercial=false,context=undefined){
  const gate=syncCondition(user,Date.now(),commercial,context);
  const row=await db.prepare(`SELECT s.sync_mode,s.store_online_pdfs,s.sync_local_pdfs,s.updated_at AS settings_version,l.payload,l.revision,l.mutation_id,COALESCE(NULLIF(l.pdf_generation,''),l.mutation_id) AS pdf_generation,
    p.object_key,p.filename,p.size_bytes FROM orna_settings s
    LEFT JOIN orna_library l ON l.user_id=s.user_id AND l.record_key=?
    LEFT JOIN orna_pdf_storage p ON p.user_id=l.user_id AND p.record_key=l.record_key
    WHERE s.user_id=? AND (${gate.sql})`).bind(key,user,...gate.args).first();
  if(row?.sync_mode!=='orna_cloud'||(row.store_online_pdfs!==1&&row.sync_local_pdfs!==1))return {failure:error(409,await resetAllowed(db,user,context)?'pdf_storage_inactive':'cloud_reset_required')};
  const consent=await db.prepare('SELECT consent_version FROM orna_library_state WHERE user_id=?').bind(user).first();
  if(!consent||row.payload===undefined)return {failure:error(403,'pdf_record_required')};
  if(!row.payload)return {failure:error(row.revision?404:403,'pdf_record_required')};
  const payload=JSON.parse(row.payload);
  if(payload.kind!=='record'||!['online_pdf','local_pdf'].includes(payload.source))return {failure:error(403,'pdf_record_required')};
  if(commercial){
    const {entitlements:{capabilities}}=await getEntitlements(db,user);
    if(!(payload.source==='local_pdf'?capabilities.local_pdf_storage:capabilities.online_pdf_storage))return {failure:error(403,'pdf_storage_not_entitled')};
  }
  if((payload.source==='local_pdf'?row.sync_local_pdfs:row.store_online_pdfs)!==1)return {failure:error(409,'pdf_storage_inactive')};
  return {...row,context,commercial,desired:pdfFilename(payload.title)};
}
const candidateKey=(user,key,name)=>encodeURIComponent(user)+'/'+key+'/'+crypto.randomUUID()+'/'+name;
async function removeObject(db,bucket,key){
  // Only unreferenced objects are ever removed; object keys are never reused.
  const row=await db.prepare('SELECT object_key FROM orna_pdf_objects o WHERE o.object_key=? AND NOT EXISTS (SELECT 1 FROM orna_pdf_storage p WHERE p.object_key=o.object_key)').bind(key).first();
  if(!row)return;
  await bucket.delete(key);
  await db.prepare('DELETE FROM orna_pdf_objects WHERE object_key=?').bind(key).run();
}
export async function collectPdfGarbage(db,bucket,user=null,now=Date.now()){
  if(!bucket)return;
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
    await bucket.delete(keys);
    await db.prepare('DELETE FROM orna_pdf_objects WHERE object_key IN ('+keys.map(()=>'?').join(',')+') AND NOT EXISTS (SELECT 1 FROM orna_pdf_storage p WHERE p.object_key=orna_pdf_objects.object_key)').bind(...keys).run();
    if(keys.length<80)return;
  }
}
async function createCandidate(db,user,key,candidate,context,commercial){
  const now=Date.now(),gate=syncCondition(user,now,commercial,context);
  const result=await db.prepare(`INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at)
    SELECT ?,?,?,? WHERE (${gate.sql})
      AND EXISTS(SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud')`)
    .bind(candidate,user,key,now,...gate.args,user).run();
  return result.meta.changes===1;
}
async function replaceObject(db,bucket,user,key,row,bytes,rename=false){
  const candidate=candidateKey(user,key,row.desired);
  if(!await createCandidate(db,user,key,candidate,row.context,row.commercial))return false;
  try{
    // A bounded legacy upload also reserves before writing bytes to R2.
    if(row.commercial&&!rename){
      const reserved=await reservePdfPart(db,user,key,candidate,0,bytes.byteLength,Date.now(),row.context);
      if(reserved!=='ok'){await removeObject(db,bucket,candidate);return reserved==='quota'?'quota':false;}
    }
    const object=await bucket.put(candidate,bytes,{httpMetadata:{contentType:'application/pdf',cacheControl:'private, no-store'}});
    return await commitObject(db,bucket,user,key,row,candidate,object.size);
  }catch(error){
    // A lost D1 response may have committed; never delete a live pointer.
    await removeObject(db,bucket,candidate).catch(()=>{});
    throw error;
  }
}
async function commitObject(db,bucket,user,key,row,candidate,size,generation=null){
  // Legacy copy/rename uses catalog revision; direct uploads use PDF generation.
  // Both compare the prior pointer and current storage settings.
  // A stale upload or rename cannot replace a newer file or resurrect a deletion.
  const now=Date.now();
  // Use the shared transactional plan resolver so complimentary grants,
  // paid periods, pending downgrades and trials match the request-time check.
  const entitlement=row.commercial?`AND (${effectivePlanSql}) IN (
    'pro', CASE WHEN json_extract(l.payload,'$.source')='online_pdf' THEN 'plus' ELSE 'pro' END
  )`:'';
  const entitlementArgs=row.commercial?[user,now]:[];
  const gate=syncCondition(user,now,row.commercial,row.context);
  const capacity=row.commercial?storageCapacity(user,now,size-(row.size_bytes??0),candidate):{sql:'1',args:[]};
  const journalFence=' AND upload_closed=0'+(row.commercial?' AND created_at>?':'');
  const [checked,write]=await db.batch([
    db.prepare('SELECT ('+capacity.sql+') AS allowed').bind(...capacity.args),
    db.prepare(`INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename)
      SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM orna_library l JOIN orna_settings s ON s.user_id=l.user_id
        WHERE l.user_id=? AND l.record_key=?
        AND ((? IS NULL AND l.revision=? AND l.mutation_id=?) OR COALESCE(NULLIF(l.pdf_generation,''),l.mutation_id)=?)
        AND s.updated_at=? AND l.payload IS NOT NULL
        AND s.sync_mode='orna_cloud' AND ((json_extract(l.payload,'$.source')='online_pdf' AND s.store_online_pdfs=1)
          OR (json_extract(l.payload,'$.source')='local_pdf' AND s.sync_local_pdfs=1)) ${entitlement})
      AND (${gate.sql}) AND (${capacity.sql})
      AND EXISTS (SELECT 1 FROM orna_pdf_objects WHERE object_key=? AND user_id=? AND record_key=? AND committed=0${journalFence})
      AND ((? IS NULL AND NOT EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND record_key=?))
        OR EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND record_key=? AND object_key=?))
      ON CONFLICT(user_id,record_key) DO UPDATE SET object_key=excluded.object_key,filename=excluded.filename
      WHERE orna_pdf_storage.object_key=?`).bind(user,key,candidate,row.desired,user,key,generation,row.revision,row.mutation_id,generation,row.settings_version,...entitlementArgs,...gate.args,...capacity.args,candidate,user,key,...(row.commercial?[now-STALE]:[]),row.object_key??null,user,key,user,key,row.object_key??null,row.object_key??null),
    db.prepare('UPDATE orna_pdf_objects SET committed=1,size_bytes=? WHERE object_key=? AND EXISTS (SELECT 1 FROM orna_pdf_storage WHERE object_key=?)').bind(size,candidate,candidate)
  ]);
  if(write.meta.changes!==1){await removeObject(db,bucket,candidate);return checked.results[0]?.allowed===0?'quota':false;}
  if(row.object_key)await removeObject(db,bucket,row.object_key).catch(()=>{});
  return true;
}

const uploadSecret=secret=>encoder.encode('orna-pdf-upload-v1:'+secret);
const signingReady=env=>/^[a-f0-9]{32}$/.test(env.ORNA_R2_ACCOUNT_ID||'')&&!!env.ORNA_R2_ACCESS_KEY_ID&&!!env.ORNA_R2_SECRET_ACCESS_KEY;
async function uploadInput(request){
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json')return null;
  const reader=request.body?.getReader();if(!reader)return null;
  let text='',length=0;const decoder=new TextDecoder();
  try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>65536)return null;text+=decoder.decode(value,{stream:true});}
    return JSON.parse(text+decoder.decode());
  }catch{return null;}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function uploadSession(env,raw,user,key,token,context){
  if(typeof raw!=='string'||raw.length>8192||!token)return null;
  try{
    const {payload:p}=await jwtVerify(raw,uploadSecret(env.BETTER_AUTH_SECRET),{algorithms:['HS256'],issuer:'swordlab-orna-upload',audience:'orna-r2-upload'});
    const scope=await extensionSessionScope(env.AUTH_DB,token,env.ORNA_CRX_EXTENSION_ID);
    if((p.reset_version??0)!==(context?.version??0)||!scope||p.sub!==user||p.key!==key||p.auth!==scope||typeof p.object!=='string'||typeof p.uploadId!=='string')return null;
    return p;
  }catch{return null;}
}
async function directUpload(env,request,user,key,token,op,context){
  const db=env.AUTH_DB,bucket=env.ORNA_STORAGE,commercial=cloudEntitlementsEnabled(env);
  if(request.method!=='POST'||!token)return error(405,'method_not_allowed');
  const input=await uploadInput(request);if(!input||typeof input!=='object'||Array.isArray(input))return error(400,'invalid_request');
  if(op==='upload-start'){
    const scope=await extensionSessionScope(db,token,env.ORNA_CRX_EXTENSION_ID);if(!scope)return error(401,'sign_in_required');
    if(!signingReady(env))return error(503,'direct_upload_unconfigured');
    const row=await reconcile(db,bucket,user,key,commercial,context);if(row.failure)return row.failure;
    if(row.object_key&&await bucket.head(row.object_key))return json({status:'stored'});
    const object=candidateKey(user,key,row.desired);
    if(!await createCandidate(db,user,key,object,context,commercial))return error(409,'pdf_retry');
    try{
      const upload=await bucket.createMultipartUpload(object,{httpMetadata:{contentType:'application/pdf',cacheControl:'private, no-store'}});
      if(!await resetAllowed(db,user,context)){
        await upload.abort().catch(()=>{});
        return error(409,'cloud_reset_required');
      }
      const session=await new SignJWT({key,object,uploadId:upload.uploadId,auth:scope,generation:row.pdf_generation,settings:row.settings_version,previous:row.object_key??null,reset_version:context?.version??0})
        .setProtectedHeader({alg:'HS256'}).setIssuer('swordlab-orna-upload').setAudience('orna-r2-upload').setSubject(user).setIssuedAt().setExpirationTime('45m').sign(uploadSecret(env.BETTER_AUTH_SECRET));
      return json({session,partSize:PART_SIZE,maxBytes:MAX_BYTES});
    }catch(e){await removeObject(db,bucket,object).catch(()=>{});throw e;}
  }
  const session=await uploadSession(env,input.session,user,key,token,context);
  if(!session)return error(403,'invalid_upload_session');
  const upload=bucket.resumeMultipartUpload(session.object,session.uploadId);
  if(op==='upload-abort'){
    // Fence new signing/commit only after R2 confirms abort. An uncertain
    // completion retains the journal and capacity until normal GC.
    try{
      await upload.abort();
      await db.prepare('UPDATE orna_pdf_objects SET upload_closed=1 WHERE object_key=? AND user_id=? AND committed=0').bind(session.object,user).run();
    }catch{/* completed or uncertain; GC retains safety */}
    return json({status:'aborted'});
  }
  const row=await access(db,user,key,commercial,context);if(row.failure)return row.failure;
  if(row.object_key&&row.filename===row.desired&&await bucket.head(row.object_key))return json({status:'stored'});
  if(!session.generation||row.pdf_generation!==session.generation||row.settings_version!==session.settings||(row.object_key??null)!==session.previous)return error(409,'pdf_retry');
  const journal=await db.prepare('SELECT object_key FROM orna_pdf_objects WHERE object_key=? AND user_id=? AND record_key=? AND committed=0 AND upload_closed=0').bind(session.object,user,key).first();
  if(!journal)return error(409,'upload_expired');
  if(op==='upload-part'){
    const {partNumber,size}=input;
    if(!Number.isInteger(partNumber)||partNumber<1||partNumber>MAX_PARTS||!Number.isInteger(size)||size<1||size>PART_SIZE)return error(400,'invalid_part');
    if(!signingReady(env))return error(503,'direct_upload_unconfigured');
    if(commercial){
      const reserved=await reservePdfPart(db,user,key,session.object,partNumber,size,Date.now(),context);
      if(reserved!=='ok')return error(409,reserved==='quota'?'storage_quota_exceeded':reserved==='invalid'?'part_size_changed':'upload_expired');
    }
    const path=session.object.split('/').map(encodeURIComponent).join('/');
    const url=new URL('https://'+env.ORNA_R2_ACCOUNT_ID+'.r2.cloudflarestorage.com/orna-storage/'+path);
    url.searchParams.set('uploadId',session.uploadId);url.searchParams.set('partNumber',String(partNumber));url.searchParams.set('X-Amz-Expires','600');
    const aws=new AwsClient({accessKeyId:env.ORNA_R2_ACCESS_KEY_ID,secretAccessKey:env.ORNA_R2_SECRET_ACCESS_KEY,region:'auto',service:'s3'});
    const signed=await aws.sign(url,{method:'PUT',headers:{'Content-Length':String(size)},aws:{signQuery:true,allHeaders:true}});
    if(!await resetAllowed(db,user,context))return error(409,'cloud_reset_required');
    return json({url:signed.url});
  }
  if(op!=='upload-complete')return error(404,'not_found');
  const {parts,size}=input;
  if(!Number.isSafeInteger(size)||size<5||size>MAX_BYTES||!Array.isArray(parts)||parts.length!==Math.ceil(size/PART_SIZE)||parts.some((p,i)=>p?.partNumber!==i+1||typeof p.etag!=='string'||!/^"?[A-Za-z0-9_-]{1,256}"?$/.test(p.etag)))return error(400,'invalid_parts');
  if(commercial&&!await reservedManifest(db,session.object,size,PART_SIZE))return error(409,'upload_reservation_required');
  try{
    // R2 validates the ETags and multipart shape; verify the actual length and
    // PDF magic before publishing the immutable object via the catalog CAS.
    const object=await upload.complete(parts.map(p=>({partNumber:p.partNumber,etag:p.etag.replace(/^"|"$/g,'')})));
    const prefix=object.size===size?await bucket.get(session.object,{range:{offset:0,length:5}}):null;
    if(!prefix||await prefix.text()!=='%PDF-'){await removeObject(db,bucket,session.object);return error(400,'invalid_pdf');}
    const committed=await commitObject(db,bucket,user,key,row,session.object,object.size,session.generation);
    if(committed!==true)return error(409,committed==='quota'?'storage_quota_exceeded':'pdf_retry');
    return json({status:'stored'});
  }catch(e){
    // On an uncertain completion, keep the candidate for the journal/GC;
    // never delete a candidate another completion might be publishing.
    const live=await access(db,user,key,commercial,context);
    if(live.object_key===session.object)return json({status:'stored'});
    throw e;
  }
}
async function reconcile(db,bucket,user,key,commercial=false,context=undefined){
  const row=await access(db,user,key,commercial,context);
  if(row.failure||!row.object_key)return row;
  if(row.filename!==row.desired){
    const old=await bucket.get(row.object_key);
    if(old)await replaceObject(db,bucket,user,key,row,old.body,true);
    return access(db,user,key,commercial,context);
  }
  return row;
}
export async function onPdfLibraryMutation(db,bucket,user,results,commercial=false,context=undefined){
  const gate=syncCondition(user,Date.now(),commercial,context);
  if(!bucket||!await resetAllowed(db,user,context))return;
  for(const result of results){
    if(result.status!=='applied')continue;
    if(result.record?.payload===null){
      await db.prepare(`DELETE FROM orna_pdf_storage WHERE user_id=? AND record_key=?
        AND EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND record_key=? AND payload IS NULL) AND (${gate.sql})`).bind(user,result.key,user,result.key,...gate.args).run();
    }else if(['online_pdf','local_pdf'].includes(result.record?.payload?.source)){
      await reconcile(db,bucket,user,result.key,commercial,context).catch(()=>{});
    }
  }
  await collectPdfGarbage(db,bucket,user);
}
async function readPdf(request){
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/pdf')return null;
  if(Number(request.headers.get('content-length'))>LIMIT)return null;
  const reader=request.body?.getReader();if(!reader)return null;
  const chunks=[];let length=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>LIMIT)return null;chunks.push(value);}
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
    if(payload.key!==key||typeof payload.session!=='string'||!validResetVersion(payload.reset_version??0))return null;
    const user=await extensionPrincipalByScope(env.AUTH_DB,payload.session,env.ORNA_CRX_EXTENSION_ID,Date.now());
    return user?.id===payload.sub?{user,context:{version:payload.reset_version??0,deviceId:payload.session.slice(7)}}:null;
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
async function content(bucket,row,request){
  if(!row.object_key)return error(404,'pdf_missing');
  const head=await bucket.head(row.object_key);if(!head)return error(404,'pdf_missing');
  const headers=new Headers({'Content-Type':'application/pdf','Content-Disposition':"inline; filename*=UTF-8''"+encodeURIComponent(row.desired).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)), 'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes','X-Robots-Tag':'noindex, nofollow'});
  const range=parseRange(request.headers.get('range'),head.size);
  if(range===false){headers.set('Content-Range','bytes */'+head.size);return new Response(null,{status:416,headers});}
  headers.set('Content-Length',String(range?.length??head.size));
  if(range)headers.set('Content-Range',`bytes ${range.offset}-${range.offset+range.length-1}/${head.size}`);
  if(request.method==='HEAD')return new Response(null,{status:range?206:200,headers});
  const object=await bucket.get(row.object_key,range?{range}:undefined);
  if(!object)return error(404,'pdf_missing');
  return new Response(object.body,{status:range?206:200,headers});
}
export async function pdfRequest(env,request,key,op,user,token,context=undefined){
  if(!keyPattern.test(key))return error(404,'not_found');
  const method=request.method;
  if(op==='content'&&!user){
    const ticket=await ticketUser(env,request,key);
    user=ticket?.user;context=ticket?.context;
    if(user&&!await ornaProductAccessAllowed(env,user.id))return json(ornaActivationRequired,403);
  }
  if(!user)return error(401,'sign_in_required');
  const db=env.AUTH_DB,bucket=env.ORNA_STORAGE,commercial=cloudEntitlementsEnabled(env);
  if(!await resetAllowed(db,user.id,context))return error(409,'cloud_reset_required');
  if(commercial&&op!=='upload-abort'){
    const gate=await cloudAccess(db,user.id);
    if(!gate.allowed)return error(409,'sync_mode_inactive');
  }
  if(!bucket)return error(503,'pdf_storage_unavailable');
  if(['upload-start','upload-part','upload-complete','upload-abort'].includes(op))return directUpload(env,request,user.id,key,token,op,context);
  if(op==='content'){
    if(!['GET','HEAD'].includes(method))return error(405,'method_not_allowed');
    const row=await access(db,user.id,key,commercial,context);
    return row.failure||content(bucket,row,request);
  }
  if(op==='open-direct'){
    if(method!=='POST'||!token)return error(405,'method_not_allowed');
    const row=await access(db,user.id,key,commercial,context);if(row.failure)return row.failure;
    if(!row.object_key||!await bucket.head(row.object_key))return error(404,'pdf_missing');
    if(!signingReady(env))return error(503,'direct_upload_unconfigured');
    const path=row.object_key.split('/').map(encodeURIComponent).join('/');
    const url=new URL('https://'+env.ORNA_R2_ACCOUNT_ID+'.r2.cloudflarestorage.com/orna-storage/'+path);
    url.searchParams.set('X-Amz-Expires','7200');
    const aws=new AwsClient({accessKeyId:env.ORNA_R2_ACCESS_KEY_ID,secretAccessKey:env.ORNA_R2_SECRET_ACCESS_KEY,region:'auto',service:'s3'});
    const signed=await aws.sign(url,{method:'GET',aws:{signQuery:true}});
    if(!await resetAllowed(db,user.id,context))return error(409,'cloud_reset_required');
    return json({url:signed.url});
  }
  if(op==='open'){
    if(method!=='POST'||!token)return error(405,'method_not_allowed');
    const row=await access(db,user.id,key,commercial,context);
    if(row.failure)return row.failure;
    if(!row.object_key||!await bucket.head(row.object_key))return error(404,'pdf_missing');
    const scope=await extensionSessionScope(db,token,env.ORNA_CRX_EXTENSION_ID);if(!scope)return error(401,'sign_in_required');
    const ticket=await new SignJWT({key,session:scope,reset_version:context?.version??0}).setProtectedHeader({alg:'HS256'})
      .setIssuer('swordlab-orna-pdf').setAudience('orna-pdf-reader').setSubject(user.id).setIssuedAt().setExpirationTime('2h').sign(ticketKey(env.BETTER_AUTH_SECRET));
    const url=new URL('/api/orna/v1/pdf/'+key+'/content',request.url);url.searchParams.set('ticket',ticket);
    return json({url:url.href});
  }
  if(op)return error(404,'not_found');
  if(!['GET','PUT'].includes(method))return error(405,'method_not_allowed');
  let row=await reconcile(db,bucket,user.id,key,commercial,context);if(row.failure)return row.failure;
  if(row.object_key&&await bucket.head(row.object_key)){
    if(row.filename!==row.desired)return error(409,'pdf_rename_pending');
    return json({status:'stored'});
  }
  if(method==='GET')return json({status:'missing'});
  const bytes=await readPdf(request);if(!bytes)return error(400,'invalid_pdf');
  const stored=await replaceObject(db,bucket,user.id,key,row,bytes);
  if(stored==='quota')return error(409,'storage_quota_exceeded');
  if(!stored){
    row=await access(db,user.id,key,commercial,context);if(row.failure)return row.failure;
    if(!row.object_key||!await bucket.head(row.object_key))return error(409,'pdf_retry');
  }
  return json({status:'stored'});
}
