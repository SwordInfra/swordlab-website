import {pdfStorageProviders} from './pdf-provider-selection.mjs';
import {storageKeyring,storageOAuthConfig} from './storage-oauth.mjs';
import {refreshStorageAccess,storageAccessCurrent} from './storage-token-lifecycle.mjs';
import {createGoogleDrivePdfProvider,verifyDriveUpload} from './google-drive-pdf-provider.mjs';
import {extensionPrincipalByScope,digest} from '../../shared/auth/extension.mjs';
import {ornaProductAccessAllowed} from './membership.mjs';
import {effectivePlanSql} from './billing.mjs';

const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
const error=(status,code)=>json({error:code},status);
const fail=code=>Error(code);
const readOps=new Set([undefined,'open','open-direct','content']);
export const isExternalReadOperation=op=>readOps.has(op);
const bindingOf=row=>digest(JSON.stringify(['orna-external-reader-v1',row.provider,row.connection_id,row.object_id,row.object_version,row.size_bytes,row.checksum,row.upload_id]));
async function load(db,user,key,now){
  return db.prepare(`SELECT p.*,s.sync_mode,s.sync_local_pdfs,s.store_online_pdfs,l.payload,c.consent_version,
    a.status AS connection_status,r.clearing,CASE WHEN r.cleared_at IS NULL THEN 0 ELSE r.reset_version END AS reset_version,
    (${effectivePlanSql}) AS plan
    FROM orna_external_pdf_locations p JOIN orna_library l ON l.user_id=p.user_id AND l.record_key=p.record_key
    JOIN orna_library_state c ON c.user_id=p.user_id JOIN orna_settings s ON s.user_id=p.user_id
    JOIN orna_storage_connections a ON a.user_id=p.user_id AND a.provider=p.provider AND a.connection_id=p.connection_id
    LEFT JOIN orna_cloud_reset r ON r.user_id=p.user_id
    WHERE p.user_id=? AND p.record_key=?`).bind(user,now,user,key).first();
}
function eligibility(row,resetVersion){
  if(!row)return [404,'pdf_missing'];
  if(row.clearing)return [409,'clear_in_progress'];
  if(row.reset_version!==resetVersion)return [409,'reading_reset_required'];
  if(row.plan!=='pro')return [403,'pdf_storage_not_entitled'];
  if(row.sync_mode!=='orna_cloud'||row.consent_version!==1)return [409,'pdf_storage_inactive'];
  const payload=JSON.parse(row.payload||'null');
  if(!payload||payload.kind!=='record'||!['online_pdf','local_pdf'].includes(payload.source))return [404,'pdf_missing'];
  if(!(payload.source==='local_pdf'?row.sync_local_pdfs:row.store_online_pdfs))return [409,'pdf_storage_inactive'];
  if(row.connection_status!=='connected')return [409,'pdf_provider_authorization_required'];
  return null;
}
function rangeOf(raw,size){
  if(raw===null)return null;
  const m=/^bytes=(\d*)-(\d*)$/.exec(raw);
  if(!m||!m[1]&&!m[2])return false;
  const first=m[1]?Number(m[1]):null,last=m[2]?Number(m[2]):null;
  if(first!==null&&!Number.isSafeInteger(first)||last!==null&&!Number.isSafeInteger(last)||first===null&&last===0)return false;
  const start=first??Math.max(0,size-last),end=first===null||last===null?size-1:Math.min(last,size-1);
  return start>=size||start>end?false:{start,end};
}
function contentHeaders(row){
  return new Headers({'Content-Type':'application/pdf','Content-Disposition':"inline; filename*=UTF-8''"+encodeURIComponent(row.filename).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)),
    'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes','X-Robots-Tag':'noindex, nofollow'});
}
const conflicts=new Set(['drive_object_changed','drive_object_mismatch','drive_integrity_mismatch','storage_connection_busy','storage_connection_changed','pdf_read_changed']);
export async function externalPdfReadRequest(env,request,op,{userId,key,scope,ticketBinding,issueTicket,resetVersion=0},{
  registry=pdfStorageProviders,access=refreshStorageAccess,adapter=createGoogleDrivePdfProvider,clock=Date.now
}={}){
  const db=env.AUTH_DB;
  if(!scope||!userId)return error(401,'sign_in_required');
  if(!readOps.has(op))return error(404,'not_found');
  if(!(op==='content'?['GET','HEAD']:op===undefined?['GET']:['POST']).includes(request.method))return error(405,'method_not_allowed');
  try{
    const authorized=async()=>(await extensionPrincipalByScope(db,scope,env.ORNA_CRX_EXTENSION_ID,clock()))?.id===userId&&await ornaProductAccessAllowed(env,userId);
    if(!await authorized())return error(401,'sign_in_required');
    const row=await load(db,userId,key,clock()),denied=eligibility(row,resetVersion);
    if(denied)return error(...denied);
    if(row.provider!=='google_drive'||!registry.some(p=>p.provider===row.provider&&p.available))return error(409,'pdf_provider_unavailable');
    const binding=await bindingOf(row);
    if(ticketBinding!==undefined&&ticketBinding!==binding)return error(409,'pdf_read_changed');
    const headers=contentHeaders(row),range=op==='content'?rangeOf(request.headers.get('range'),row.size_bytes):null;
    if(range===false){headers.set('Content-Range','bytes */'+row.size_bytes);return new Response(null,{status:416,headers});}
    const ring=storageKeyring(env);
    try{storageOAuthConfig(env,row.provider);}catch{return error(503,'storage_oauth_unconfigured');}
    if(!ring)return error(503,'storage_oauth_unconfigured');
    const grant=await access(db,env,ring,userId,row.connection_id,fetch,clock);
    if(grant.provider!==row.provider||grant.expiresAt<=clock())return error(409,'pdf_provider_authorization_required');
    const isCurrent=async version=>{
      if(version!==grant.version||grant.expiresAt<=clock()||!await authorized()||!await storageAccessCurrent(db,userId,row.connection_id,version,clock()))return false;
      const current=await load(db,userId,key,clock());
      return !eligibility(current,resetVersion)&&await bindingOf(current)===binding;
    };
    const provider=adapter({connectionId:row.connection_id,getAccess:async()=>grant,isCurrent});
    const current=async()=>{if(!await isCurrent(grant.version))throw fail('pdf_read_changed');};
    if(op!=='content'||request.method==='HEAD'){
      const meta=await provider.stat(row.object_id);
      verifyDriveUpload(meta,{fileId:row.object_id,size:row.size_bytes,sha256:row.checksum});
      if(meta.revisionId!==row.object_version)throw fail('drive_object_changed');
      await current();
      if(op===undefined)return json({status:'stored'});
      if(op==='open'||op==='open-direct')return json({url:await issueTicket(binding),cache_version:op==='open-direct'?binding:undefined});
    }
    const start=range?.start??0,end=range?.end??row.size_bytes-1;
    headers.set('Content-Length',String(end-start+1));
    if(range)headers.set('Content-Range',`bytes ${start}-${end}/${row.size_bytes}`);
    if(request.method==='HEAD')return new Response(null,{status:range?206:200,headers});
    const response=await provider.read(row.object_id,{start,end,size:row.size_bytes,revisionId:row.object_version,sha256:row.checksum});
    try{await current();}catch(e){await response.body?.cancel();throw e;}
    return new Response(response.body,{status:range?206:200,headers});
  }catch(e){
    if(e.message==='drive_object_missing')return error(404,'pdf_missing');
    if(['storage_authorization_required','storage_connection_invalid','drive_permission_denied'].includes(e.message))return error(409,'pdf_provider_authorization_required');
    if(conflicts.has(e.message))return error(409,e.message);
    if(e.message==='drive_rate_limited')return error(429,e.message);
    return error(503,'pdf_storage_unavailable');
  }
}
