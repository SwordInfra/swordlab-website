import {abandonExternalUpload} from './external-pdf-locators.mjs';
import {createDriveUploadService} from './external-pdf-upload-service.mjs';
import {createGoogleDrivePdfProvider} from './google-drive-pdf-provider.mjs';
import {pdfStorageProviders} from './pdf-provider-selection.mjs';
import {storageKeyring,storageOAuthConfig} from './storage-oauth.mjs';
import {refreshStorageAccess,storageAccessCurrent} from './storage-token-lifecycle.mjs';
import {extensionSessionScope,extensionPrincipalByScope} from '../../shared/auth/extension.mjs';
import {ornaProductAccessAllowed} from './membership.mjs';
import {getEntitlements} from './billing.mjs';
import {pdfFilename} from './pdf-storage.mjs';

const maxChunk=8*1024**2,maxFile=1024**3;
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const keyPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
const error=(status,code)=>json({error:code},status);
const invalid=()=>Error('invalid_request');
export const isExternalUploadOperation=op=>op==='external-upload-start'||op==='external-upload-step'||op==='external-upload-abandon';

async function boundedBody(request,limit){
  const raw=request.headers.get('content-length');
  if(raw!==null&&(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)>limit))throw invalid();
  const reader=request.body?.getReader();
  if(!reader){if(raw!==null&&Number(raw)!==0)throw invalid();return new Uint8Array();}
  const chunks=[];let size=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>limit)throw invalid();chunks.push(value);}
    if(raw!==null&&size!==Number(raw))throw invalid();
    const out=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){out.set(chunk,offset);offset+=chunk.byteLength;}
    return out;
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function startInput(request){
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json')throw invalid();
  let input;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedBody(request,1024)));}catch{throw invalid();}
  if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).length!==3||
    !uuid(input.upload_id)||!Number.isSafeInteger(input.size_bytes)||input.size_bytes<5||input.size_bytes>maxFile||!digest(input.sha256))throw invalid();
  return input;
}
async function stepInput(request){
  if(request.headers.get('content-type')!=='application/octet-stream')throw invalid();
  const upload_id=request.headers.get('x-orna-upload-id'),raw=request.headers.get('x-orna-upload-offset'),hash=request.headers.get('x-orna-chunk-sha256');
  if(!uuid(upload_id)||!/^\d+$/.test(raw||'')||!Number.isSafeInteger(Number(raw))||Number(raw)>maxFile||!digest(hash))throw invalid();
  const bytes=await boundedBody(request,maxChunk);
  const computed=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
  if(computed!==hash)throw invalid();
  return {upload_id,offset:Number(raw),bytes};
}
async function recordSnapshot(db,user,key){
  return db.prepare(`SELECT s.updated_at AS settings_version,s.sync_mode,s.pdf_storage_provider,s.store_online_pdfs,s.sync_local_pdfs,
    l.payload,COALESCE(NULLIF(l.pdf_generation,''),l.mutation_id) AS generation,c.consent_version,
    COALESCE((SELECT clearing FROM orna_cloud_reset WHERE user_id=s.user_id),0) AS clearing
    FROM orna_settings s JOIN orna_library l ON l.user_id=s.user_id
    JOIN orna_library_state c ON c.user_id=s.user_id WHERE s.user_id=? AND l.record_key=?`).bind(user,key).first();
}

const retryCodes=new Set(['pdf_upload_changed','pdf_upload_busy_or_changed','pdf_upload_offset_changed','pdf_source_hash_invalid','storage_connection_changed','storage_connection_busy','drive_object_conflict','drive_integrity_mismatch','drive_object_missing','drive_object_mismatch','drive_object_changed','drive_quota_exceeded','storage_authorization_required','storage_connection_invalid','drive_permission_denied']);
export async function externalPdfUploadRequest(env,request,key,op,user,token,{
  resetVersion=0,registry=pdfStorageProviders,scope=extensionSessionScope,access=refreshStorageAccess,adapter=createGoogleDrivePdfProvider,
  clock=Date.now,principal=extensionPrincipalByScope,productAccess=ornaProductAccessAllowed
}={}){
  if(!user||!token)return error(401,'sign_in_required');
  if(!keyPattern.test(key)||!isExternalUploadOperation(op))return error(404,'not_found');
  if(request.method!=='POST')return error(405,'method_not_allowed');
  if(new URL(request.url).search)return error(400,'invalid_request');
  const db=env.AUTH_DB,userId=user.id;
  try{
    if(op==='external-upload-abandon'){
      if(request.headers.get('content-type')?.split(';')[0]!=='application/json')throw invalid();
      let input;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await boundedBody(request,1024)));}catch{throw invalid();}
      if(!input||Object.keys(input).length!==2||!uuid(input.upload_id)||input.confirm!==true)throw invalid();
      const deviceScope=await scope(db,token,env.ORNA_CRX_EXTENSION_ID,clock());
      if(!deviceScope?.startsWith('device:')||(await principal(db,deviceScope,env.ORNA_CRX_EXTENSION_ID,clock()))?.id!==userId)return error(401,'sign_in_required');
      if(!await productAccess(env,userId))return error(403,'orna_activation_required');
      return await abandonExternalUpload(db,userId,key,input.upload_id,deviceScope,env.ORNA_CRX_EXTENSION_ID,clock())?json({status:'abandoned'}):error(409,'pdf_upload_busy_or_changed');
    }
    const input=op==='external-upload-start'?await startInput(request):await stepInput(request);
    if(!registry.some(p=>p.provider==='google_drive'&&p.available))return error(409,'pdf_provider_unavailable');
    const deviceScope=await scope(db,token,env.ORNA_CRX_EXTENSION_ID,clock());
    if(!deviceScope?.startsWith('device:')||(await principal(db,deviceScope,env.ORNA_CRX_EXTENSION_ID,clock()))?.id!==userId)return error(401,'sign_in_required');
    const row=await recordSnapshot(db,userId,key);
    if(!row||row.pdf_storage_provider!=='google_drive')return error(409,'pdf_provider_unavailable');
    const payload=JSON.parse(row.payload||'null');
    if(!payload||payload.kind!=='record'||typeof payload.title!=='string'||!['online_pdf','local_pdf'].includes(payload.source))return error(403,'pdf_record_required');
    if(row.sync_mode!=='orna_cloud'||row.clearing||row.consent_version!==1||
      !(payload.source==='online_pdf'?row.store_online_pdfs:row.sync_local_pdfs))return error(409,'pdf_storage_inactive');
    if((await getEntitlements(db,userId,clock())).effective_plan!=='pro')return error(403,'pdf_storage_not_entitled');
    if(!await productAccess(env,userId))return error(403,'orna_activation_required');
    const ring=storageKeyring(env);
    try{storageOAuthConfig(env,'google_drive');}catch{return error(503,'storage_oauth_unconfigured');}
    if(!ring)return error(503,'storage_oauth_unconfigured');
    const connection=await db.prepare("SELECT connection_id FROM orna_storage_connections WHERE user_id=? AND provider='google_drive' AND status='connected'").bind(userId).first();
    if(!connection)return error(409,'pdf_provider_authorization_required');
    const pending=await db.prepare('SELECT upload_id,connection_id,settings_version,pdf_generation,filename,size_bytes,checksum FROM orna_external_pdf_uploads WHERE user_id=? AND record_key=?').bind(userId,key).first();
    const live=await db.prepare('SELECT upload_id,connection_id,filename,size_bytes,checksum FROM orna_external_pdf_locations WHERE user_id=? AND record_key=?').bind(userId,key).first();
    const filename=pdfFilename(payload.title),isStart=op==='external-upload-start';
    let uploadId=input.upload_id,size=input.size_bytes,checksum=input.sha256;
    if(pending){
      if(pending.connection_id!==connection.connection_id||pending.settings_version!==row.settings_version||pending.pdf_generation!==row.generation||pending.filename!==filename||
        (isStart&&(size!==pending.size_bytes||checksum!==pending.checksum))||(!isStart&&uploadId!==pending.upload_id))return isStart?json({error:'pdf_upload_restart_required',uploadId:pending.upload_id},409):error(409,'pdf_upload_changed');
      uploadId=pending.upload_id;size=pending.size_bytes;checksum=pending.checksum;
    }else if(live){
      if(live.connection_id!==connection.connection_id||live.filename!==filename||uploadId!==live.upload_id||
        (isStart&&(size!==live.size_bytes||checksum!==live.checksum)))return error(409,'pdf_upload_changed');
      size=live.size_bytes;checksum=live.checksum;
    }else if(!isStart)return error(409,'pdf_upload_changed');
    else if(await db.prepare('SELECT 1 AS present FROM orna_pdf_locations WHERE user_id=? AND record_key=?').bind(userId,key).first())return error(409,'pdf_upload_changed');
    if(!isStart&&(input.offset+input.bytes.byteLength>size||
      (input.bytes.byteLength>0&&input.offset+input.bytes.byteLength!==size&&input.bytes.byteLength%(256*1024)!==0)))return error(400,'invalid_request');
    const grant=await access(db,env,ring,userId,connection.connection_id,fetch,clock);
    if(grant.provider!=='google_drive'||grant.expiresAt<=clock())return error(409,'pdf_provider_authorization_required');
    const isCurrent=async version=>grant.expiresAt>clock()&&version===grant.version&&
      await storageAccessCurrent(db,userId,connection.connection_id,version,clock())&&
      (await principal(db,deviceScope,env.ORNA_CRX_EXTENSION_ID,clock()))?.id===userId&&await productAccess(env,userId);
    // The snapshot is derived exclusively from authenticated server state.
    const snapshot={userId,resetVersion,recordKey:key,provider:'google_drive',connectionId:connection.connection_id,connectionVersion:grant.version,
      deviceScope,clientId:env.ORNA_CRX_EXTENSION_ID,settingsVersion:row.settings_version,pdfGeneration:row.generation,
      uploadId,filename,size,checksum};
    const service=createDriveUploadService({db,ring,adapter:adapter({connectionId:connection.connection_id,getAccess:async()=>grant,isCurrent}),clock});
    return json(isStart?await service.begin(snapshot):await service.step(snapshot,input.offset,input.bytes));
  }catch(e){
    const code=e?.message;
    if(code==='invalid_request'||code==='pdf_chunk_invalid'||code==='drive_chunk_invalid')return error(400,'invalid_request');
    if(code==='drive_rate_limited')return error(429,code);
    if(retryCodes.has(code))return error(409,code==='storage_authorization_required'||code==='storage_connection_invalid'?'pdf_provider_authorization_required':code);
    return error(503,'pdf_storage_unavailable');
  }
}
