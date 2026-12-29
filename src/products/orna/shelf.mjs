import {digest} from '../../shared/auth/extension.mjs';
import {catalogStatement} from './library.mjs';
import {ornaProductAccessAllowed} from './membership.mjs';
import {effectivePlanSql} from './billing.mjs';
import {readingAccess,readingSnapshot} from './reading-reset.mjs';

const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const invalid=()=>error(400,'invalid_request');
const denied=()=>error(401,'sign_in_required');
const unavailable=()=>error(409,'record_unavailable');
const keyPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const validKey=k=>typeof k==='string'&&keyPattern.test(k);
// Leave headroom for D1's bind limit in the batched position lookup.
const batchSize=80;
const hintLimit=8;
// Check live access on each operation. The effective plan includes active
// subscriptions, trials and grants. Disabled sync must not look like an empty shelf.
export async function shelfAccess(env,id,request){
  if(!await ornaProductAccessAllowed(env,id))return error(403,'orna_activation_required');
  const db=env.AUTH_DB;
  const reset=await readingAccess(db,id,request,false);
  if(reset.error)return error(409,reset.error);
  const row=await db.prepare(`SELECT (${effectivePlanSql}) AS plan,s.sync_mode,s.store_online_pdfs,
    s.sync_local_pdfs,s.online_pdf_preference,c.* FROM user u
    LEFT JOIN orna_settings s ON s.user_id=u.id
    LEFT JOIN orna_library_state c ON c.user_id=u.id WHERE u.id=? AND u.emailVerified=1`)
    .bind(id,Date.now(),id).first();
  if(!row)return denied();
  if(!['plus','pro'].includes(row.plan))return error(403,'cloud_sync_not_entitled');
  if(row.sync_mode!=='orna_cloud')return error(409,'sync_mode_inactive');
  if(row.consent_version!==1)return error(403,'library_consent_required');
  // A staged D1 rollout may not have a committed revision counter yet.
  // Never synthesize a checkpoint from export activity or the catalog cursor.
  return {catalog_cursor:row.sequence,shelf_version:row.shelf_revision??null,shelf_scope:'library-web',
    plan:row.plan,reset_version:reset.version,sync_local_pdfs:row.plan==='pro'&&row.sync_local_pdfs===1,
    store_online_pdfs:row.store_online_pdfs===1,online_pdf_preference:row.online_pdf_preference};
}

// Progress and catalog keys have distinct account-scoped identities.
const progressKey=(id,payload)=>digest(JSON.stringify(['orna-progress-v1',id,
  payload.source==='local_pdf'?'local:'+payload.local_id:payload.url]));

async function catalog(db,id,version,key,after=0,ceiling=null){
  const [rows]=await readingSnapshot(db,id,version,[
    catalogStatement(db,id,{after,key,ceiling,shelf:true,limit:batchSize})
  ]);
  return rows.results;
}

// library/list view=shelf projects the same catalog cursor for interactive
// reading. Only sync clients need field clocks, categories and local paths.
export async function listShelf(db,id,settings,input){
  const {key=null,after=0,since=null,scope}=input;
  if(Object.keys(input).some(k=>!['view','key','after','since','scope'].includes(k))||
    key!==null&&(!validKey(key)||Object.hasOwn(input,'after'))||
    !Number.isSafeInteger(after)||after<0||
    since!==null&&(key!==null||!Object.hasOwn(input,'after')||!Number.isSafeInteger(since)||since<0))return invalid();
  const gap=settings.shelf_version-since;
  let delta=Number.isSafeInteger(settings.shelf_version)&&since!==null&&scope===settings.shelf_scope&&gap>=0&&after<=settings.catalog_cursor;
  let rows=[],progress_hints=[];
  if(delta&&gap){
    rows=await catalog(db,id,settings.reset_version,null,after,settings.catalog_cursor);
    const remaining=gap-rows.length;
    delta=remaining>=0&&rows.length<=batchSize;
    if(delta&&remaining){
      // Hints are opaque account-scoped identifiers, never web positions or
      // paths. Time only ranks candidates. Clients must account for the entire
      // revision gap against their checkpoint or request a full snapshot.
      const [latest,fence]=await readingSnapshot(db,id,settings.reset_version,[
        db.prepare('SELECT record_key AS key,revision FROM orna_progress WHERE user_id=? ORDER BY updated_at DESC LIMIT ?')
          .bind(id,Math.min(remaining,hintLimit)),
        db.prepare('SELECT shelf_revision AS revision FROM orna_library_state WHERE user_id=?').bind(id)
      ]);
      // A concurrent write must not stand in for an earlier missing change.
      delta=fence.results[0]?.revision===settings.shelf_version;
      if(delta)progress_hints=latest.results;
    }
  }
  const cursor=since!==null&&!delta?0:after;
  if(!delta)rows=await catalog(db,id,settings.reset_version,key,cursor);
  const page=rows.slice(0,batchSize);
  const sources=['online_pdf','local_pdf','web'];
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

// The same generation fence protects both catalog-bound progress and media.
async function readGeneration(db,id,version,key,created){
  if(!validKey(key))return invalid();
  const [row]=await catalog(db,id,version,key);
  if(!row)return unavailable();
  const payload=JSON.parse(row.payload);
  if(payload.source==='web'||String(payload.created_at)!==created)return unavailable();
  return {row,payload};
}

function checkOriginal(settings,entry){
  if(entry.payload.source==='local_pdf'){
    if(settings.plan!=='pro')return error(403,'pdf_storage_not_entitled');
    if(!settings.sync_local_pdfs)return error(409,'pdf_storage_inactive');
    if(!entry.row.object_id)return error(404,'pdf_missing');
  }
}

// A record may be removed and recreated under the same key while R2 is
// opening the stream. Recheck its generation and immutable object pointer
// before giving the client any bytes, including a cover or range response.
export async function readMedia(db,id,request,settings,key,cover,open){
  const version=settings.reset_version;
  const entry=await readGeneration(db,id,version,key,request.headers.get('X-Orna-Record-Created-At'));
  if(entry instanceof Response)return entry;
  const {row}=entry;
  if(!cover){
    const failure=checkOriginal(settings,entry);
    if(failure)return failure;
    if(!row.object_id)return error(404,'pdf_missing');
  }
  const result=await open();
  if(!result.ok)return result;
  let current=false;
  try{
    const [latest]=await catalog(db,id,version,row.key);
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

// Bind a normal progress change to the edition the reader actually opened.
// Validate both keys and the device before handing it to the shared CAS.
export async function bindProgress(db,id,settings,session,input){
  if(!Array.isArray(input.changes)||input.changes.length!==1)return invalid();
  const c=input.changes[0];
  if(!Number.isSafeInteger(c?.created_at)||!Number.isSafeInteger(c.page)||
    !Number.isSafeInteger(c.operation_at)||c.operation_at<=0||c.device_id!==session.device)return invalid();
  const entry=await readGeneration(db,id,settings.reset_version,c.record_key,String(c.created_at));
  if(entry instanceof Response)return entry;
  const failure=checkOriginal(settings,entry);
  if(failure)return failure;
  const {row,payload}=entry;
  if(row.page_count!=null&&c.page>row.page_count)return error(400,'page_count_mismatch');
  if(c.key!==await progressKey(id,payload))return invalid();
  delete c.record_key;
  delete c.created_at;
  return {key:row.key,createdAt:payload.created_at,source:payload.source,device:session.device,accessHash:session.hash};
}
