import {digest} from '../../shared/auth/extension.mjs';
import {catalogStatement,unpackTimes,libraryRequest,readingChange} from './library.mjs';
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
  const state=await shelfRequirements(env,id,request);
  return state instanceof Response?state:state.required?error(state.required.status,state.required.code):state.access;
}
export async function shelfRequirements(env,id,request){
  if(!await ornaProductAccessAllowed(env,id))return error(403,'orna_activation_required');
  const db=env.AUTH_DB;
  const reset=await readingAccess(db,id,request,false);
  if(reset.error)return error(409,reset.error);
  const row=await db.prepare(`SELECT (${effectivePlanSql}) AS plan,s.updated_at AS settings_updated_at,s.sync_mode,s.store_online_pdfs,
    s.sync_local_pdfs,s.online_pdf_preference,c.* FROM user u
    LEFT JOIN orna_settings s ON s.user_id=u.id
    LEFT JOIN orna_library_state c ON c.user_id=u.id WHERE u.id=? AND u.emailVerified=1`)
    .bind(id,Date.now(),id).first();
  if(!row)return denied();
  if(!['plus','pro'].includes(row.plan))return error(403,'cloud_sync_not_entitled');
  const state={plan:row.plan,reset_version:reset.version,settings_updated_at:row.settings_updated_at??0};
  if(row.sync_mode!=='orna_cloud')return {...state,required:{status:409,code:'sync_mode_inactive'}};
  if(row.consent_version!==1)return {...state,required:{status:403,code:'library_consent_required'}};
  // A staged D1 rollout may not have a committed revision counter yet.
  // Never synthesize a checkpoint from export activity or the catalog cursor.
  const access={catalog_cursor:row.sequence,shelf_version:row.shelf_revision??null,shelf_scope:'library-web',
    plan:row.plan,reset_version:reset.version,sync_local_pdfs:row.plan==='pro'&&row.sync_local_pdfs===1,
    store_online_pdfs:row.store_online_pdfs===1,online_pdf_preference:row.online_pdf_preference};
  return {...state,access};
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
// reading. Categories and books share a cursor and a single revision fence.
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
  const items=[],payloads=[],categories=[],removed_keys=[];
  for(const row of page){
    const p=JSON.parse(row.payload);
    if(!p)removed_keys.push(row.key);
    else if(p.kind==='category')categories.push({key:row.key,id:p.id,name:p.name});
    else if(sources.includes(p.source)){items.push(row);payloads.push(p);}
  }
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
    const {source,url,title,created_at,local_id,category_id}=payloads[i],pos=progress.get(keys[i]);
    const common={key:item.key,progress_key:keys[i],title,created_at,source,local_id,category_id,
      ...readingFields(payloads[i],unpackTimes(item))};
    if(source==='web')return {...common,url,page_count:null,
      cover:false,stored:false,cover_version:null,file_version:null,page:null,operation_at:null,revision:0};
    const online=source==='online_pdf';
    const stored=!!item.object_id&&(online?settings.store_online_pdfs:settings.sync_local_pdfs);
    return {...common,url:online?url:null,page_count:item.page_count,
      cover:!!item.cover_key,stored,
      cover_version:item.cover_key?await digest(item.cover_key):null,
      file_version:stored?await digest(item.object_id):null,
      page:pos?.page??null,operation_at:pos?.operation_at??null,revision:pos?.revision??0};
  }));
  return json({...settings,records,categories,delta,removed_keys,progress_hints,catalog_changes:delta?page.length:0,
    next_cursor:page.at(-1)?.sequence??cursor,has_more:rows.length>batchSize});
}

function readingFields(payload,{last_read_at,fields}){
  return {last_read_at:last_read_at??null,reading_status:payload.reading_status,reading_status_at:fields?.reading_status??null};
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

const binding=({row,payload},session)=>({key:row.key,createdAt:payload.created_at,source:payload.source,
  device:session.device,accessHash:session.hash});

// Merge a sparse library/push observation against the latest catalog row.
// Retry a competing edit against its new field clocks, without disclosing
// private catalog data or modifying the independent progress revision.
export async function observeReading(db,id,settings,session,input,created){
  const c=readingChange(input);
  if(!c)return invalid();
  const resetVersion=settings.reset_version;
  for(let attempt=0;attempt<3;attempt++){
    const entry=await readGeneration(db,id,resetVersion,c.key,created);
    if(entry instanceof Response)return entry;
    const failure=checkOriginal(settings,entry);
    if(failure)return failure;
    const {row,payload}=entry;
    if((c.reading_started_at??c.last_read_at)<payload.created_at)return invalid();
    let {fields,last_read_at=0}=unpackTimes(row);
    const result=()=>json({results:[{key:c.key,status:'applied',...readingFields(payload,{last_read_at,fields})}]});
    // A later sample or retry from the same session must not undo an
    // explicit reset that happened after the original qualifying event.
    const promote=payload.reading_status==='unread'&&c.reading_started_at!==null&&
      c.reading_started_at>(fields?.reading_status??0);
    if(!promote&&c.last_read_at<=last_read_at)return result();
    if(row.mutation_id===c.mutation_id)return invalid();
    if(promote){
      payload.reading_status='reading';
      fields={...fields,reading_status:c.reading_started_at};
    }
    last_read_at=Math.max(last_read_at,c.last_read_at);
    const change={key:c.key,mutation_id:c.mutation_id,payload,base_revision:row.revision,last_read_at,
      ...(fields?{field_times:fields}:{})};
    const response=await libraryRequest(db,id,'push',{changes:[change]},Date.now(),{resetVersion,reader:binding(entry,session)});
    if(!response.ok)return response;
    const {results}=await response.json();
    if(results[0].status==='applied')return result();
  }
  return error(503,'library_unavailable');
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

// Check the opened PDF generation and its original before binding a read
// or progress update to the active device.
export async function bindReading(db,id,settings,session,key,created,position=null){
  const entry=await readGeneration(db,id,settings.reset_version,key,created);
  if(entry instanceof Response)return entry;
  const failure=checkOriginal(settings,entry);
  if(failure)return failure;
  if(position){
    if(entry.row.page_count!=null&&position.page>entry.row.page_count)return error(400,'page_count_mismatch');
    if(position.key!==await progressKey(id,entry.payload))return invalid();
  }
  return binding(entry,session);
}

// Bind a normal progress change to the edition the reader actually opened.
// Validate both keys and the device before handing it to the shared CAS.
export async function bindProgress(db,id,settings,session,input){
  if(!Array.isArray(input.changes)||input.changes.length!==1)return invalid();
  const c=input.changes[0];
  if(!Number.isSafeInteger(c?.created_at)||!Number.isSafeInteger(c.page)||
    !Number.isSafeInteger(c.operation_at)||c.operation_at<=0||c.device_id!==session.device)return invalid();
  const reader=await bindReading(db,id,settings,session,c.record_key,String(c.created_at),c);
  if(reader instanceof Response)return reader;
  delete c.record_key;
  delete c.created_at;
  return reader;
}
