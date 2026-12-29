import {createAuth} from '../../shared/auth/auth.mjs';
import {digest,mobileClient,randomToken,refreshMobileDevice} from '../../shared/auth/extension.mjs';
import {leaseCapacity,LEASE_TTL,renewOnlineLease,validClientIp} from './online-leases.mjs';
import {ornaProductAccessAllowed} from './membership.mjs';
import {effectivePlanSql} from './billing.mjs';
import {readingAccess,readingSnapshot} from './reading-reset.mjs';
import {progressRequest} from './progress.mjs';
import {metadataRequest} from './pdf-metadata.mjs';
import {pdfRequest} from './pdf-storage.mjs';
import {mobileShare} from './mobile-share.mjs';

export const mobilePrefix='/api/orna/v1/mobile/';
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const invalid=()=>error(400,'invalid_request');
const denied=()=>error(401,'sign_in_required');
const leaseDenied=()=>error(409,'device_limit_reached');
const unavailable=()=>error(409,'record_unavailable');
const keyPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const validKey=k=>typeof k==='string'&&keyPattern.test(k);
// Leave headroom for D1's bind limit in the batched position lookup.
const batchSize=80;
const hintLimit=8;
const mobileV3=request=>request.headers.get('X-Orna-Mobile-Version')==='3';
const versionedMobile=request=>mobileV3(request)||request.headers.get('X-Orna-Mobile-Version')==='2';

// Check live access on each operation. The effective plan includes active
// subscriptions, trials and grants. Disabled sync must not look like an empty shelf.
async function permission(env,id,request){
  if(!await ornaProductAccessAllowed(env,id))return error(403,'orna_activation_required');
  const db=env.AUTH_DB;
  const reset=await readingAccess(db,id,request,false);
  if(reset.error)return error(409,reset.error);
  // c.* lets a Worker deployed before migration 0055 read the same small
  // account row. Only the explicitly selected response fields leave the API.
  const row=await db.prepare(`SELECT (${effectivePlanSql}) AS plan,s.sync_mode,s.store_online_pdfs,
    s.sync_local_pdfs,s.online_pdf_preference,c.*,coalesce(e.revision,0) AS export_revision FROM user u
    LEFT JOIN orna_export_state e ON e.user_id=u.id
    LEFT JOIN orna_settings s ON s.user_id=u.id
    LEFT JOIN orna_library_state c ON c.user_id=u.id WHERE u.id=? AND u.emailVerified=1`)
    .bind(id,Date.now(),id).first();
  if(!row)return denied();
  if(!['plus','pro'].includes(row.plan))return error(403,'cloud_sync_not_entitled');
  if(row.sync_mode!=='orna_cloud')return error(409,'sync_mode_inactive');
  if(row.consent_version!==1)return error(403,'library_consent_required');
  const versioned=versionedMobile(request),independent=versioned&&row.shelf_revision!=null;
  return {catalog_cursor:row.sequence,shelf_version:independent?row.shelf_revision:row.export_revision,
    ...(versioned?{shelf_scope:(independent?'library':'export')+(mobileV3(request)?'-web':'')}:{}),
    plan:row.plan,reset_version:reset.version,sync_local_pdfs:row.plan==='pro'&&row.sync_local_pdfs===1,
    store_online_pdfs:row.store_online_pdfs===1,online_pdf_preference:row.online_pdf_preference};
}

async function signIn(env,ctx,request,body,ip){
  const {email,password,platform}=body;
  if(!['ios','ipados'].includes(platform)||typeof email!=='string'||email.length>254||
     typeof password!=='string'||password.length>128)return invalid();
  const origin=new URL(request.url).origin;
  // Use the same Better Auth HTTP handler (including rate limits) without
  // relaying browser cookies or exposing its general-purpose web session.
  const headers={'content-type':'application/json',origin};
  if(ip)headers['cf-connecting-ip']=ip;
  const result=await createAuth(env,origin,ctx).handler(new Request(origin+'/api/auth/sign-in/email',{
    method:'POST',headers,body:JSON.stringify({email,password})
  }));
  if(result.status===429)return error(429,'rate_limited');
  if(result.status>=500)return error(503,'mobile_unavailable');
  if(!result.ok)return result.status===403?error(403,'email_not_verified'):error(401,'invalid_credentials');
  const {user,token}=await result.json();
  if(!user?.id||!token)return denied();
  const db=env.AUTH_DB;
  try{
    const allowed=await permission(env,user.id,request);
    if(allowed instanceof Response)return allowed;
    const now=Date.now(),capacity=leaseCapacity(user.id,now);
    const access=randomToken(),refresh=randomToken(),device=crypto.randomUUID(),expires=now+3600000;
    const row=await db.prepare(`INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,
      access_expires_at,created_at,lease_expires_at,last_active_at,browser,platform,last_ip)
      SELECT ?,s.userId,?,?,?,?,?,?,?,'orna',?,? FROM session s JOIN user u ON u.id=s.userId
      WHERE s.token=? AND s.userId=? AND u.emailVerified=1 AND ${capacity.sql} RETURNING id`)
      .bind(device,mobileClient,await digest(refresh),await digest(access),expires,now,now+LEASE_TTL,now,
        platform,ip,token,user.id,...capacity.args).first();
    return row?json({access_token:access,refresh_token:refresh,device_id:device,expires_at:expires,
      user:{id:user.id,name:user.name,email:user.email},plan:allowed.plan,reset_version:allowed.reset_version}):leaseDenied();
  }finally{
    await db.prepare('DELETE FROM session WHERE token=? AND userId=?').bind(token,user.id).run();
  }
}

async function refresh(env,request,body,ip){
  let allowed;
  const result=await refreshMobileDevice(env.AUTH_DB,body,Date.now(),{ip},async id=>{
    allowed=await permission(env,id,request);
    return !(allowed instanceof Response);
  });
  if(allowed instanceof Response)return allowed;
  if(!result)return denied();
  if(result.error)return error(409,result.error);
  return json({...result,plan:allowed.plan,reset_version:allowed.reset_version});
}

// Preserve the extension's distinct, account-scoped identity for progress.
const progressKey=(id,payload)=>digest(JSON.stringify(['orna-progress-v1',id,
  payload.source==='local_pdf'?'local:'+payload.local_id:payload.url]));

async function catalog(db,id,version,key,after=0,ceiling=null,withWeb=false){
  const delta=ceiling!==null;
  const [rows]=await readingSnapshot(db,id,version,[db.prepare(`SELECT l.record_key AS key,l.payload,l.sequence,
    m.cover_key,m.page_count,p.object_id FROM orna_library l
    LEFT JOIN orna_pdf_metadata m ON m.user_id=l.user_id AND m.record_key=l.record_key
    LEFT JOIN orna_pdf_locations p ON p.user_id=l.user_id AND p.record_key=l.record_key AND p.provider='orna_cloud'
    WHERE l.user_id=? AND ${key?'l.record_key=?':delta?'l.sequence>? AND l.sequence<=?':'l.sequence>?'}
    ${delta?'':withWeb?"AND json_extract(l.payload,'$.source') IN ('online_pdf','local_pdf','web')":
      "AND json_extract(l.payload,'$.source') IN ('online_pdf','local_pdf')"}
    ORDER BY l.sequence LIMIT ?`).bind(id,key??after,...(delta?[ceiling]:[]),batchSize+1)]);
  return rows.results;
}

async function library(db,id,settings,params){
  const key=params.get('key'),raw=params.get('after')??'0',after=Number(raw);
  if(key!==null&&!validKey(key)||!/^\d+$/.test(raw)||!Number.isSafeInteger(after))return invalid();
  const since=params.get('since');
  if(since!==null&&(key!==null||!params.has('after')||!/^\d+$/.test(since)||!Number.isSafeInteger(Number(since))))return invalid();
  // A checkpoint from another counter cannot explain changes, even when
  // both counters happen to match. Legacy clients omit the scope entirely.
  const sameScope=params.get('scope')===(settings.shelf_scope??null);
  const gap=settings.shelf_version-Number(since);
  const independent=['library','library-web'].includes(settings.shelf_scope);
  const withWeb=settings.shelf_scope?.endsWith('-web');
  let delta=since!==null&&sameScope&&gap>=0&&(independent||gap<=batchSize)&&after<=settings.catalog_cursor;
  let rows=[],progress_hints=[];
  if(delta&&gap){
    rows=await catalog(db,id,settings.reset_version,null,after,settings.catalog_cursor);
    const remaining=gap-rows.length;
    // One book's revision can account for many turns since the checkpoint.
    // The export counter also tracks unrelated writes. Keep its old bounds.
    delta=remaining>=0&&rows.length<=batchSize&&(independent||remaining<=hintLimit);
    if(delta&&remaining){
      // Hints are opaque account-scoped identifiers, never web positions or
      // paths. Time only ranks candidates. Clients must account for the entire
      // revision gap against their checkpoint or request a full snapshot.
      const [latest,fence]=await readingSnapshot(db,id,settings.reset_version,[
        db.prepare('SELECT record_key AS key,revision FROM orna_progress WHERE user_id=? ORDER BY updated_at DESC LIMIT ?')
          .bind(id,Math.min(remaining,hintLimit)),
        db.prepare(independent
          ?'SELECT shelf_revision AS revision FROM orna_library_state WHERE user_id=?'
          :'SELECT revision FROM orna_export_state WHERE user_id=?').bind(id)
      ]);
      // A concurrent write must not stand in for an earlier missing change.
      delta=fence.results[0]?.revision===settings.shelf_version;
      if(delta)progress_hints=latest.results;
    }
  }
  const cursor=since!==null&&!delta?0:after;
  if(!delta)rows=await catalog(db,id,settings.reset_version,key,cursor,null,withWeb);
  const page=rows.slice(0,batchSize);
  const sources=withWeb?['online_pdf','local_pdf','web']:['online_pdf','local_pdf'];
  const items=delta?page.filter(r=>sources.includes(JSON.parse(r.payload)?.source)):page;
  const removed_keys=delta?page.filter(r=>r.payload===null).map(r=>r.key):[];
  const payloads=items.map(row=>JSON.parse(row.payload));
  const keys=await Promise.all(payloads.map(p=>p.source==='web'?null:progressKey(id,p)));
  const positions=keys.filter(Boolean);
  const progress=new Map();
  if(positions.length){
    const [result]=await readingSnapshot(db,id,settings.reset_version,[db.prepare(
      'SELECT record_key,page,revision,operation_at FROM orna_progress WHERE user_id=? AND record_key IN ('+positions.map(()=>'?').join(',')+')'
    ).bind(id,...positions)]);
    for(const record of result.results)progress.set(record.record_key,record);
  }
  const records=await Promise.all(items.map(async(item,i)=>{
    const {source,url,title,created_at}=payloads[i],pos=progress.get(keys[i]);
    if(source==='web')return {key:item.key,progress_key:null,title,created_at,source,url,page_count:null,
      cover:false,stored:false,cover_version:null,file_version:null,page:null,operation_at:null,revision:0};
    const online=source==='online_pdf';
    const stored=!!item.object_id&&(online?settings.store_online_pdfs:settings.sync_local_pdfs);
    return {key:item.key,progress_key:keys[i],title,created_at,source,url:online?url:null,page_count:item.page_count,
      cover:!!item.cover_key,stored,
      cover_version:item.cover_key?await digest(item.cover_key):null,
      file_version:stored?await digest(item.object_id):null,
      page:pos?.page??null,operation_at:pos?.operation_at??null,revision:pos?.revision??0};
  }));
  return json({...settings,records,delta,removed_keys,progress_hints,catalog_changes:delta?page.length:0,
    next_cursor:page.at(-1)?.sequence??cursor,has_more:rows.length>batchSize});
}

// A record may be removed and recreated under the same key while R2 is
// opening the stream. Recheck its generation and immutable object pointer
// before giving the client any bytes, including a cover or range response.
async function media(env,request,user,token,settings,row,cover){
  const version=settings.reset_version;
  const result=cover?await metadataRequest(env,request,user,row.key,'cover',version):
    await pdfRequest(env,request,row.key,'content',user,token,version);
  if(!result.ok)return result;
  let current=false;
  try{
    const [latest]=await catalog(env.AUTH_DB,user.id,version,row.key);
    const pointer=cover?'cover_key':'object_id';
    current=latest?.[pointer]===row[pointer]&&
      JSON.parse(latest.payload).created_at===JSON.parse(row.payload).created_at;
    if(!current)return unavailable();
    if(!cover)result.headers.set('X-Orna-File-Version',await digest(row.object_id));
    return result;
  }finally{
    if(!current)await result.body?.cancel();
  }
}

async function saveProgress(db,user,settings,body,row,payload,versioned){
  if(!Number.isSafeInteger(body.operation_at)||body.operation_at<=0||!Number.isSafeInteger(body.page))return invalid();
  if(row.page_count!=null&&body.page>row.page_count)return versioned?error(400,'page_count_mismatch'):invalid();
  const change={key:await progressKey(user.id,payload),page:body.page,operation_at:body.operation_at,
    device_id:user.device,mutation_id:body.mutation_id,base_revision:body.base_revision};
  const response=await progressRequest(db,user.id,'push',{changes:[change]},Date.now(),{
    resetVersion:settings.reset_version,reader:{key:row.key,createdAt:payload.created_at,source:payload.source,device:user.device,accessHash:user.accessHash}
  });
  if(!response.ok)return response;
  const {results:[{status,record}]}=await response.json();
  if(!record)return unavailable();
  return json({status,record:{page:record.page,revision:record.revision,operation_at:record.operation_at}});
}

export async function mobileRequest(request,env,ctx,{readBody,bearer}){
  const url=new URL(request.url),op=url.pathname.slice(mobilePrefix.length);
  const pdf=/^pdf\/([^/]+)\/(content|cover)$/.exec(op);
  const share=op==='share'&&mobileV3(request);
  const post=['session','logout','refresh','progress'].includes(op);
  if(!share&&!post&&!pdf&&!['library','heartbeat'].includes(op))return error(404,'not_found');
  const contentHead=pdf?.[2]==='content'&&request.method==='HEAD';
  if(share?!['POST','PUT'].includes(request.method):!contentHead&&request.method!==(post?'POST':'GET'))return error(405,'method_not_allowed');
  if(request.headers.has('origin')&&request.headers.get('origin')!==url.origin)return error(403,'invalid_origin');
  let body;
  if(post)try{body=await readBody(request,4096);}catch{return invalid();}
  const db=env.AUTH_DB,ip=validClientIp(request.headers.get('cf-connecting-ip'));
  if(op==='session')return signIn(env,ctx,request,body,ip);
  if(op==='refresh')return refresh(env,request,body,ip);
  if(op==='logout'){
    if(typeof body.refresh_token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(body.refresh_token))return invalid();
    await db.prepare('DELETE FROM orna_device_session WHERE client_id=? AND refresh_hash=?')
      .bind(mobileClient,await digest(body.refresh_token)).run();
    return json({ok:true});
  }
  const token=bearer(request);
  if(!token)return denied();
  const accessHash=await digest(token);
  // A rotated token has no grace period on mobile. Extension credentials
  // cannot be used on this audience, or vice versa.
  const user=await db.prepare(`SELECT d.id AS device,d.user_id AS id FROM orna_device_session d
    JOIN user u ON u.id=d.user_id WHERE d.client_id=? AND d.access_hash=?
    AND d.access_expires_at>? AND u.emailVerified=1`).bind(mobileClient,accessHash,Date.now()).first();
  if(!user)return denied();
  const settings=await permission(env,user.id,request);
  if(settings instanceof Response)return settings;
  if(!await renewOnlineLease(db,user.id,user.device,Date.now(),{ip}))return leaseDenied();
  if(op==='heartbeat')return json(settings);
  if(op==='library')return library(db,user.id,settings,url.searchParams);
  if(!request.headers.has('X-Orna-Reset-Version'))return error(409,'reading_reset_required');
  if(share)return mobileShare(request,env,{...user,accessHash},settings,readBody);
  const key=pdf?pdf[1]:body.key;
  if(!validKey(key))return invalid();
  const [row]=await catalog(db,user.id,settings.reset_version,key);
  if(!row)return unavailable();
  const payload=JSON.parse(row.payload);
  if(pdf?request.headers.get('X-Orna-Record-Created-At')!==String(payload.created_at):body.created_at!==payload.created_at)return unavailable();
  if(pdf?.[2]==='cover')return media(env,request,user,token,settings,row,true);
  if(payload.source==='local_pdf'){
    if(settings.plan!=='pro')return error(403,'pdf_storage_not_entitled');
    if(!settings.sync_local_pdfs)return error(409,'pdf_storage_inactive');
    if(!row.object_id)return error(404,'pdf_missing');
  }
  if(op==='progress')return saveProgress(db,{...user,accessHash},settings,body,row,payload,versionedMobile(request));
  if(!row.object_id)return error(404,'pdf_missing');
  return media(env,request,user,token,settings,row,false);
}
