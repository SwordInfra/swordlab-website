import {mobileClient} from '../../shared/auth/extension.mjs';
import {newLibraryRecord} from './library.mjs';
import {effectivePlanSql} from './billing.mjs';
import {readingBatch,readingSnapshot} from './reading-reset.mjs';
import {readPdf,stageMobilePdf} from './pdf-storage.mjs';
import {storageCapacity} from './storage-quota.mjs';

const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const invalid=()=>error(400,'invalid_request');
const unavailable=()=>error(409,'record_unavailable');

// Store the public source only. Never fetch a shared URL from the Worker,
// archive a private reader route or pass a signed delivery URL to other devices.
function link(input){
  if(Object.keys(input).some(k=>!['url','title','source','shared_at'].includes(k))||
     typeof input.url!=='string'||input.url.length>4096||/[\u0000-\u001f\u007f]/.test(input.url))return null;
  try{
    const url=new URL(input.url);
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password||
      (url.hostname==='swordlab.dev'&&/^\/(?:orna\/pdf|api\/orna\/v1\/(?:mobile\/)?pdf)\//.test(url.pathname))||
      (url.hostname.endsWith('.r2.cloudflarestorage.com')&&url.searchParams.has('X-Amz-Signature')))return null;
    const path=decodeURIComponent(url.pathname);
    const source=input.source??(url.protocol==='https:'&&/\.pdf$/i.test(path)?'online_pdf':'web');
    if(source==='online_pdf'){
      if(url.protocol!=='https:')return null;
      url.hash='';
    }else if(source!=='web')return null;
    return {source,url:url.href,title:input.title??(source==='online_pdf'&&path.split('/').pop()||url.hostname),shared:input.shared_at};
  }catch{return null;}
}

// A deterministic UUID-shaped local_id lets multiple devices race to add the
// same bytes without introducing a separate index or exposing a device path.
// The catalog key also includes the account and source, just like desktop.
async function local(request,bytes){
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const content_hash=btoa(String.fromCharCode(...hash)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
  hash[6]=(hash[6]&15)|64;
  hash[8]=(hash[8]&63)|128;
  const hex=Array.from(hash.subarray(0,16),n=>n.toString(16).padStart(2,'0')).join('');
  const local_id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
  const title=decodeURIComponent(request.headers.get('X-Orna-Title')||'Untitled PDF');
  return {source:'local_pdf',url:null,local_id,content_hash,title,shared:Number(request.headers.get('X-Orna-Shared-At'))};
}

export async function mobileShare(request,env,user,settings,readBody){
  const {id}=user,db=env.AUTH_DB,version=settings.reset_version;
  const started=Date.now();
  let file,input,settingsVersion;
  if(request.method==='PUT'){
    if(settings.plan!=='pro')return error(403,'pdf_storage_not_entitled');
    if(!settings.sync_local_pdfs)return error(409,'pdf_storage_inactive');
    const prefs=await db.prepare('SELECT pdf_storage_provider,updated_at FROM orna_settings WHERE user_id=?').bind(id).first();
    if(prefs?.pdf_storage_provider!=='orna_cloud')return error(409,'pdf_provider_unavailable');
    settingsVersion=prefs.updated_at;
    if(!env.ORNA_STORAGE)return error(503,'pdf_storage_unavailable');
    file=await readPdf(request,error(413,'pdf_too_large'));
    if(file instanceof Response)return file;
    if(!file)return error(400,'invalid_pdf');
    try{input=await local(request,file);}catch{return invalid();}
  }else{
    try{input=link(await readBody(request,16384));}catch{return invalid();}
  }
  if(!input||typeof input.title!=='string'||!Number.isSafeInteger(input.shared)||input.shared<=0)return invalid();
  const payload={kind:'record',source:input.source,url:input.url,local_id:input.local_id??null,
    content_hash:input.content_hash??null,title:input.title.trim(),category_id:null,reading_status:'unread',
    created_at:Math.min(input.shared,started)};
  const record=await newLibraryRecord(id,payload);
  if(!record)return invalid();
  const {key}=record;
  // A retry must not reserve additional space, rename a book or rewrite progress.
  const lookup=()=>db.prepare('SELECT payload FROM orna_library WHERE user_id=? AND record_key=?').bind(id,key);
  const existing=()=>json({status:'existing',source:payload.source,key});
  const [before]=await readingSnapshot(db,id,version,[lookup()]);
  if(before.results[0]?.payload)return existing();
  const staged=file?await stageMobilePdf(env,id,key,payload.title,file,version):null;
  if(staged instanceof Response)return staged;
  try{
    const [state,write,after]=await publish(db,user,version,record,staged,payload.created_at,lookup,settingsVersion);
    const check=state.results[0];
    if(!check.live)return unavailable();
    // D1 may also count writes made by export and shelf triggers.
    if(write.results[0]?.record_key===key)return json({status:'added',source:payload.source,key});
    if(after.results[0]?.payload)return existing();
    if(!check.space)return error(409,'storage_quota_exceeded');
    if(!check.slot)return error(409,'record_quota_exceeded');
    return unavailable();
  }finally{
    // Also safe on a lost D1 acknowledgement. Only unreferenced candidates
    // can be removed, and failed cleanup falls back to the existing collector.
    if(staged)await staged.discard();
  }
}

function publish(db,user,version,record,staged,created,lookup,settingsVersion){
  const {id,device,accessHash}=user,{key,value}=record,now=Date.now(),mutation=crypto.randomUUID();
  const slot=record.quota(now);
  const space=staged?storageCapacity(id,now,staged.size,staged.object):{sql:'1',args:[]};
  const live=`EXISTS (SELECT 1 FROM orna_device_session d
    JOIN user u ON u.id=d.user_id AND u.emailVerified=1
    JOIN orna_settings s ON s.user_id=d.user_id AND s.sync_mode='orna_cloud'
    JOIN orna_library_state l ON l.user_id=d.user_id AND l.consent_version=1
    WHERE d.user_id=? AND d.id=? AND d.client_id=? AND d.access_hash=? AND d.access_expires_at>? AND d.lease_expires_at>?
      AND (NOT EXISTS (SELECT 1 FROM orna_membership_cutover WHERE id=1)
        OR EXISTS (SELECT 1 FROM orna_memberships WHERE user_id=d.user_id))
      AND (${effectivePlanSql}) IN (${staged?"'pro'":"'pro','plus'"})
      ${staged?`AND s.sync_local_pdfs=1 AND s.pdf_storage_provider='orna_cloud' AND s.updated_at=?
        AND EXISTS (SELECT 1 FROM orna_pdf_objects WHERE object_key=? AND user_id=? AND record_key=?
          AND committed=0 AND upload_closed=0 AND created_at>?)`:''})`;
  const args=[id,device,mobileClient,accessHash,now,now,id,now,...(staged?[settingsVersion,staged.object,id,key,now-3600000]:[])];
  // Publish catalog row and immutable pointer in one transaction. Neither a
  // failed R2 write nor a quota/device race can leave an empty book behind.
  return readingBatch(db,id,version,[
    db.prepare(`SELECT ${live} AS live,(${slot.sql}) AS slot,(${space.sql}) AS space`).bind(...args,...slot.args,...space.args),
    db.prepare(`INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at,pdf_generation)
      SELECT ?,?,?,1,sequence+1,?,?,? FROM orna_library_state
      WHERE user_id=? AND sequence<9007199254740991 AND ${live} AND (${slot.sql}) AND (${space.sql})
      ON CONFLICT(user_id,record_key) DO UPDATE SET payload=excluded.payload,
        revision=orna_library.revision+1,sequence=excluded.sequence,mutation_id=excluded.mutation_id,
        updated_at=excluded.updated_at,pdf_generation=excluded.pdf_generation,field_times=NULL
      WHERE orna_library.payload IS NULL AND orna_library.revision<9007199254740991
        AND max(orna_library.updated_at,coalesce(json_extract(orna_library.field_times,'$.deleted_at'),0))<? RETURNING record_key`)
      .bind(id,key,value,mutation,now,mutation,id,...args,...slot.args,...space.args,created),
    lookup(),
    db.prepare(`UPDATE orna_library_state SET sequence=sequence+1 WHERE user_id=?
      AND EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND record_key=? AND mutation_id=?)`).bind(id,id,key,mutation),
    ...(staged?[
      db.prepare(`INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename)
        SELECT user_id,record_key,?,? FROM orna_library WHERE user_id=? AND record_key=? AND mutation_id=?`)
        .bind(staged.object,staged.filename,id,key,mutation),
      db.prepare(`UPDATE orna_pdf_objects SET committed=1,size_bytes=? WHERE object_key=?
        AND EXISTS (SELECT 1 FROM orna_pdf_storage WHERE object_key=?)`).bind(staged.size,staged.object,staged.object)
    ]:[])
  ]);
}
