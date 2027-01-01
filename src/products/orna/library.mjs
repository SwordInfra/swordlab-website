import {readingBatch,readingSnapshot} from './reading-reset.mjs';
import {readingGuard} from './reading-guard.mjs';
import {cloudAccessCondition} from './cloud-retention.mjs';
import {publicMetadata} from './pdf-metadata.mjs';
import {modeStatement} from './settings.mjs';
import {plans,effectivePlanSql} from './billing.mjs';

const BATCH_SIZE=20, MAX_PAYLOAD=8192;
const MAX_REVISION=Number.MAX_SAFE_INTEGER;
const encoder=new TextEncoder();
const base64url=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const validKey=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value);
const validUUID=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const validCounter=value=>Number.isSafeInteger(value)&&value>=0;
const exact=(object,keys)=>object&&typeof object==='object'&&!Array.isArray(object)&&Object.keys(object).length===keys.length&&keys.every(k=>Object.hasOwn(object,k));
const validText=(value,max)=>typeof value==='string'&&value.length>0&&value.length<=max&&value.trim()===value&&!/[\u0000-\u001f\u007f]/.test(value);
// A local source URL is metadata, not a network location or server file.
function validLocalUrl(value){
  if(value===null)return true; // legacy and genuinely unlinked records
  if(!validText(value,4096))return false;
  try{
    const u=new URL(value);
    return u.protocol==='file:'&&!u.host&&!u.username&&!u.password&&!u.search&&!u.hash&&u.href===value&&decodeURIComponent(u.pathname).toLowerCase().endsWith('.pdf')&&!/[\u0000-\u001f\u007f]/.test(decodeURIComponent(u.pathname));
  }catch{return false;}
}
const categoryFields=['kind','id','name'];
const recordFields=['kind','source','url','local_id','content_hash','title','category_id','reading_status','created_at'];
function validPayload(p){
  if(p===null)return true;
  if(p?.kind==='category')return exact(p,categoryFields)&&validUUID(p.id)&&validText(p.name,128);
  if(!exact(p,recordFields)||p.kind!=='record'||!validText(p.title,1024)||!(p.category_id===null||validUUID(p.category_id))||!['unread','reading','finished'].includes(p.reading_status)||!validCounter(p.created_at))return false;
  if(p.source==='local_pdf')return validLocalUrl(p.url)&&validUUID(p.local_id)&&(p.content_hash===null||validKey(p.content_hash));
  if(!['online_pdf','web'].includes(p.source)||p.local_id!==null||p.content_hash!==null||!validText(p.url,4096))return false;
  try{
    const u=new URL(p.url);
    return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&u.href===p.url&&(p.source==='web'||!u.hash);
  }catch{return false;}
}
// Canonical field order makes identical mutation retries independent of JSON property order.
function serialize(p){
  if(p===null)return null;
  return JSON.stringify(Object.fromEntries((p.kind==='category'?categoryFields:recordFields).map(k=>[k,p[k]])));
}
export async function expectedKey(userId,p){
  const identity=p.kind==='category'?p.id:p.source==='local_pdf'?p.local_id:p.url;
  const type=p.kind==='category'?'category':p.source;
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(['orna-library-v1',userId,type,identity])))));
}
// Keep per-field operation times outside the identity/payload contract.
const editableFields=p=>p?.kind==='category'?['name']:p?.kind==='record'?['title','category_id','reading_status']:[];
function validFieldTimes(p,t){
  return p!==null&&t&&typeof t==='object'&&!Array.isArray(t)&&
    Object.entries(t).every(([field,time])=>editableFields(p).includes(field)&&Number.isSafeInteger(time)&&time>0);
}
function serializeTimes(t){
  return t===undefined?null:JSON.stringify(Object.fromEntries(Object.entries(t).sort(([a],[b])=>a.localeCompare(b))));
}
// Timed tombstones share the existing JSON column but retain the old
// public field_times=null shape for clients that predate deletion times.
const mutationTimes=c=>serializeTimes(c.payload===null&&c.deleted_at!==undefined?{deleted_at:c.deleted_at}:c.field_times);
// Only rows with a known read time need an envelope. Keep the submitted time
// distinct from the winning time so exact CAS retries remain identifiable.
const storedTimes=c=>c.last_read_at===undefined?mutationTimes(c):JSON.stringify({
  last_read_at:c.last_read_at,submitted_read_at:c.last_read_at,fields:c.field_times??null
});
export function unpackTimes(row){
  const stored=JSON.parse(row.field_times);
  return stored?.last_read_at?stored:{fields:stored};
}
const changeFields=['key','payload','base_revision','mutation_id'];
export function readingChange(body){
  if(!exact(body,['changes'])||!Array.isArray(body.changes)||body.changes.length!==1)return null;
  const c=body.changes[0];
  if(!exact(c,['key','mutation_id','last_read_at','reading_started_at'])||!validKey(c.key)||!validUUID(c.mutation_id)||
    !validCounter(c.last_read_at)||!c.last_read_at)return null;
  const start=c.reading_started_at;
  return start===null||validCounter(start)&&start>0&&start<=c.last_read_at?c:null;
}
async function validChange(userId,c){
  const keys=[...changeFields];
  if(c?.last_read_at!==undefined){
    if(c.payload?.kind!=='record'||!Number.isSafeInteger(c.last_read_at)||c.last_read_at<=0)return false;
    keys.push('last_read_at');
  }
  if(c?.field_times!==undefined){
    if(!validFieldTimes(c.payload,c.field_times))return false;
    keys.push('field_times');
  }
  if(c?.deleted_at!==undefined){
    if(c.payload!==null||!Number.isSafeInteger(c.deleted_at)||c.deleted_at<=0)return false;
    keys.push('deleted_at');
  }
  return exact(c,keys)&&validKey(c.key)&&validCounter(c.base_revision)&&validUUID(c.mutation_id)&&validPayload(c.payload)&&
    (c.payload===null||(encoder.encode(serialize(c.payload)).length<=MAX_PAYLOAD&&c.key===await expectedKey(userId,c.payload)));
}
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const disabled=()=>error(409,'sync_mode_inactive');
const stateStatement=(db,userId)=>db.prepare('SELECT consent_version,sequence FROM orna_library_state WHERE user_id=?').bind(userId);
const columns='record_key AS key,payload,revision,sequence,mutation_id,updated_at,field_times';
const metadataColumns=',(SELECT page_count FROM orna_pdf_metadata m WHERE m.user_id=orna_library.user_id AND m.record_key=orna_library.record_key) AS page_count,(SELECT cover_key FROM orna_pdf_metadata m WHERE m.user_id=orna_library.user_id AND m.record_key=orna_library.record_key) AS cover_key';
// One cursor and record query serves synchronization and the shelf projection.
// A delta includes tombstones and categories so the revision gap is auditable.
export function catalogStatement(db,id,{after=0,key=null,ceiling=null,shelf=false,limit=BATCH_SIZE}={}){
  const extra=shelf?",(SELECT object_id FROM orna_pdf_locations p WHERE p.user_id=orna_library.user_id AND p.record_key=orna_library.record_key AND provider='orna_cloud') AS object_id":"";
  return db.prepare(`SELECT ${columns}${metadataColumns}${extra} FROM orna_library WHERE user_id=?
    AND ${key?'record_key=?':'sequence>?'} ${ceiling!==null?'AND sequence<=?':''}
    ${shelf&&ceiling===null?(key?"AND json_extract(payload,'$.source') IN ('online_pdf','local_pdf','web')":"AND payload IS NOT NULL"):''}
    ORDER BY sequence LIMIT ?`).bind(id,key??after,...(ceiling!==null?[ceiling]:[]),limit+1);
}
// Only a new or resurrected active record consumes a Plus record slot.
// Evaluate against all entitlement sources and existing rows inside the same D1
// transaction as the CAS write; concurrent requests cannot both take the last
// slot. An active paid Plus period takes precedence over an overlapping trial.
// Pending Pro-to-Plus downgrade keeps Pro until its effective time; an
// active complimentary Pro grant overrides Plus without touching billing.
function activeRecordQuota(userId,change,now){
  if(change.payload?.kind!=='record')return {sql:'1',args:[]};
  return {sql:`(
    (${effectivePlanSql})<>'plus'
    OR EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND record_key=?
      AND json_extract(payload,'$.kind')='record')
    OR (SELECT COUNT(*) FROM orna_library WHERE user_id=? AND json_extract(payload,'$.kind')='record')<?
  )`,args:[userId,now,userId,change.key,userId,plans.plus.limits.synced_records]};
}
// A client with add-only access can supply one new, unread record. Derive
// omitted keys here so every client uses the same URL canonicalization.
async function prepareCreate(userId,body,now,staged){
  if(!exact(body,['changes'])||!Array.isArray(body.changes)||body.changes.length!==1)return false;
  const c=body.changes[0],p=c?.payload;
  if(c?.base_revision!==0||p?.kind!=='record'||p.reading_status!=='unread'||
    !validCounter(p.created_at)||!p.created_at||c.field_times!==undefined||c.last_read_at!==undefined)return false;
  if(staged){
    if(p.source!=='local_pdf'||p.url!==null||c.key!==staged.key)return false;
  }else{
    if(!['web','online_pdf'].includes(p.source)||!validText(p.url,4096))return false;
    try{
      const url=new URL(p.url);
      if(url.hostname==='swordlab.dev'&&/^\/(?:orna\/pdf|api\/orna\/v1)\//.test(url.pathname)||
        url.hostname.endsWith('.r2.cloudflarestorage.com')||
        [...url.searchParams.keys()].some(k=>/^(?:x-amz|x-goog)-signature$/i.test(k)))return false;
      if(p.source==='online_pdf'){
        if(url.protocol!=='https:')return false;
        url.hash='';
      }
      p.url=url.href;
    }catch{return false;}
  }
  p.created_at=Math.min(p.created_at,now);
  if(c.key===undefined)c.key=await expectedKey(userId,p);
  return true;
}

// A share may use an existing category or create one with the book. Never
// accept a standalone category mutation or an unsynchronized category ID.
async function shareCategory(db,userId,version,id,encoded,now){
  if(id===null)return encoded===null?null:error(400,'invalid_request');
  const key=await expectedKey(userId,{kind:'category',id});
  if(encoded===null)return {
    sql:`EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND record_key=?
      AND json_extract(payload,'$.kind')='category' AND json_extract(payload,'$.id')=?)`,
    args:[userId,key,id]
  };
  let name;
  try{name=decodeURIComponent(encoded).trim();}catch{return error(400,'invalid_request');}
  if(!validText(name,40))return error(400,'invalid_request');
  // SQLite lower() folds ASCII only. Compare names in JS, then fence new
  // and renamed categories by their monotonic sequence in the write batch.
  const [categories]=await readingSnapshot(db,userId,version,[db.prepare(
    `SELECT sequence,json_extract(payload,'$.name') AS name FROM orna_library
      WHERE user_id=? AND json_extract(payload,'$.kind')='category'`).bind(userId)]);
  const normalized=name.toLowerCase();
  if(name==='未分类'||categories.results.some(row=>row.name.toLowerCase()===normalized))
    return {sql:'0',args:[],reason:'category_name_taken'};
  const latest=categories.results.reduce((max,row)=>Math.max(max,row.sequence),0);
  const mutation=crypto.randomUUID();
  return {
    sql:`NOT EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND record_key=?)
      AND NOT EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND sequence>? AND json_extract(payload,'$.kind')='category')`,
    args:[userId,key,userId,latest],
    // Only the immediately preceding record write can authorize the insert.
    // Conflicts, tombstones and quota failures all report zero changes.
    commit:[
      db.prepare('UPDATE orna_library_state SET sequence=sequence+1 WHERE user_id=? AND changes()=1').bind(userId),
      db.prepare(`INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at,pdf_generation,field_times)
        SELECT user_id,?,?,1,sequence,?,?,?,? FROM orna_library_state WHERE user_id=? AND changes()=1`)
        .bind(key,serialize({kind:'category',id,name}),mutation,now,mutation,serializeTimes({name:now}),userId)
    ]
  };
}

// A sparse move is an explicit operation, separate from create-only writes.
// Re-read after a concurrent rename or reading update. A different source
// category or book generation cannot be overwritten by a stale share sheet.
export async function moveCategory(db,userId,resetVersion,session,body,created,categoryName){
  const c=body?.changes?.[0];
  if(!exact(body,['changes'])||!Array.isArray(body.changes)||body.changes.length!==1||
    !exact(c,['key','mutation_id','from_category_id','category_id'])||!validKey(c.key)||!validUUID(c.mutation_id)||
    ![c.from_category_id,c.category_id].every(id=>id===null||validUUID(id))||
    c.from_category_id===c.category_id)return error(400,'invalid_request');
  const reply=status=>json({results:[{key:c.key,status}]});
  for(let attempt=0;attempt<3;attempt++){
    const [rows]=await readingSnapshot(db,userId,resetVersion,[catalogStatement(db,userId,{key:c.key,shelf:true})]);
    const row=rows.results[0],payload=row&&JSON.parse(row.payload);
    if(!payload||String(payload.created_at)!==created)return error(409,'record_unavailable');
    if(payload.category_id===c.category_id)return reply('applied');
    if(payload.category_id!==c.from_category_id||row.mutation_id===c.mutation_id)return reply('conflict');
    const now=Date.now();
    const {fields,last_read_at}=unpackTimes(row);
    payload.category_id=c.category_id;
    const change={key:c.key,payload,base_revision:row.revision,mutation_id:c.mutation_id,
      field_times:{...fields,category_id:now},...(last_read_at?{last_read_at}:{})};
    const response=await libraryRequest(db,userId,'push',{changes:[change]},now,{resetVersion,moveSession:session,categoryName});
    if(!response.ok)return response;
    if((await response.json()).results[0].status==='applied')return reply('applied');
  }
  return reply('conflict');
}

// Recheck the actual token and lease in the write transaction. An upload
// can outlive a sign-out, rotation, settings change or subscription.
function creationGuard(userId,session,now,staged){
  const live=`EXISTS (SELECT 1 FROM orna_device_session d
    JOIN user u ON u.id=d.user_id AND u.emailVerified=1
    JOIN orna_library_state l ON l.user_id=d.user_id AND l.consent_version=1
    WHERE d.user_id=? AND d.client_id=? AND d.access_hash=? AND d.access_expires_at>? AND d.lease_expires_at>?
      AND (NOT EXISTS (SELECT 1 FROM orna_membership_cutover WHERE id=1)
        OR EXISTS (SELECT 1 FROM orna_memberships WHERE user_id=d.user_id)))`;
  const args=[userId,session.clientId,session.hash,now,now];
  if(!staged)return {sql:live,args};
  return {sql:live+' AND ('+staged.live.sql+')',args:[...args,...staged.live.args]};
}
const select=(db,userId,key,quota)=>db.prepare('SELECT '+columns+metadataColumns+
  (quota?',NOT '+quota.sql+' AS plan_quota_blocked':'')+' FROM orna_library WHERE user_id=? AND record_key=?')
  .bind(...(quota?.args??[]),userId,key);
const enabled=result=>result.results[0]?.sync_mode==='orna_cloud';
const deserialize=row=>{
  if(!row)return null;
  const {page_count,cover_key,plan_quota_blocked,...rest}=row;
  const {fields:times,last_read_at}=unpackTimes(row);
  const payload=row.payload===null?null:JSON.parse(row.payload);
  return {...rest,payload,field_times:payload?times:null,
    ...(payload?.kind==='record'&&last_read_at?{last_read_at}:{}),
    ...(!payload&&times?.deleted_at?{deleted_at:times.deleted_at}:{}),
    ...(payload&&(page_count||cover_key)?{pdf_metadata:publicMetadata(row)}:{})};
};
function accessError(mode,state){
  if(!enabled(mode))return disabled();
  if(!state)return error(403,'library_consent_required');
  return null;
}
export function libraryConsentStatement(db,userId,now,gate){
  return db.prepare(`INSERT INTO orna_library_state(user_id,consent_version,consented_at)
    SELECT ?,1,? WHERE EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud')
    AND (${gate.sql})
    ON CONFLICT(user_id) DO NOTHING`).bind(userId,now,userId,...gate.args);
}
export async function libraryRequest(db,userId,op,body,now=Date.now(),{resetVersion=0,writeSession=null,staged=null,reader=null,moveSession=null,categoryName=null}={}){
  const gate=cloudAccessCondition(userId,now);
  const checks=[];
  if(writeSession||moveSession||reader){
    if(writeSession&&(op!=='push'||!await prepareCreate(userId,body,now,staged)))return error(400,'invalid_request');
    const live=reader?readingGuard(userId,reader,now):creationGuard(userId,writeSession??moveSession,now,staged);
    const space=staged?.space??{sql:'1',args:[]};
    checks.push(db.prepare(`SELECT (${live.sql}) AS live,(${space.sql}) AS space`).bind(...live.args,...space.args));
    gate.sql+=` AND (${live.sql}) AND (${space.sql})`;
    gate.args.push(...live.args,...space.args);
  }
  if(op==='consent'){
    if(!exact(body,['version'])||body.version!==1)return error(400,'invalid_request');
  }else if(op==='list'){
    if(!exact(body,['after'])||!validCounter(body.after))return error(400,'invalid_request');
  }else if(op==='push'){
    if(!exact(body,['changes'])||!Array.isArray(body.changes)||body.changes.length<1||body.changes.length>BATCH_SIZE||!(await Promise.all(body.changes.map(c=>validChange(userId,c)))).every(Boolean)||new Set(body.changes.map(c=>c.key)).size!==body.changes.length)return error(400,'invalid_request');
  }else return error(404,'not_found');

  if(op==='consent'){
    const [mode,_,stateResult]=await readingBatch(db,userId,resetVersion,[
      modeStatement(db,userId,now),
      libraryConsentStatement(db,userId,now,gate),
      stateStatement(db,userId)
    ]);
    return accessError(mode,stateResult.results[0])||json({version:1});
  }

  if(op==='list'){
    // Sequence cursor is durable, unlike timestamps or OFFSET. A row changed
    // during pagination moves forward and will be seen in a later page.
    const [mode,stateResult,rows]=await readingSnapshot(db,userId,resetVersion,[
      modeStatement(db,userId,now),stateStatement(db,userId),
      catalogStatement(db,userId,{after:body.after})
    ]);
    const state=stateResult.results[0],failure=accessError(mode,state);
    if(failure)return failure;
    if(body.after>state.sequence)return error(400,'invalid_cursor');
    const records=rows.results.slice(0,BATCH_SIZE).map(deserialize);
    return json({pdf_metadata_supported:true,records,next_cursor:records.at(-1)?.sequence??body.after,has_more:rows.results.length>BATCH_SIZE});
  }

  let category;
  if(writeSession||moveSession){
    category=await shareCategory(db,userId,resetVersion,body.changes[0].payload.category_id,categoryName,now);
    if(category instanceof Response)return category;
    if(category){
      checks.push(db.prepare(`SELECT (${category.sql}) AS available`).bind(...category.args));
      gate.sql+=` AND (${category.sql})`;
      gate.args.push(...category.args);
    }
  }

  // A counter increment and its CAS mutation share a D1 transaction. Gaps
  // on rejected/retried writes are harmless; the cursor never moves backward.
  const statements=body.changes.flatMap(c=>{
    const quota=activeRecordQuota(userId,c,now);
    return [
    db.prepare(`UPDATE orna_library_state SET sequence=sequence+1
      WHERE user_id=? AND sequence<?
      AND EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud') AND (${gate.sql})`)
      .bind(userId,MAX_REVISION,userId,...gate.args),
    db.prepare(`INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at,pdf_generation,field_times)
      SELECT ?,?,?,1,sequence,?,?,?,? FROM orna_library_state
      WHERE user_id=? AND sequence<?
        AND EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud')
        AND (${gate.sql})
        AND (EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND record_key=?)
         OR (?=0 AND ? IS NOT NULL))
        ${quota.args.length?'AND '+quota.sql:''}
      ON CONFLICT(user_id,record_key) DO UPDATE SET
        payload=excluded.payload,revision=orna_library.revision+1,sequence=excluded.sequence,
        mutation_id=excluded.mutation_id,updated_at=excluded.updated_at,
        field_times=CASE WHEN json_extract(orna_library.payload,'$.created_at')=json_extract(excluded.payload,'$.created_at')
          AND json_extract(orna_library.field_times,'$.last_read_at')>COALESCE(json_extract(excluded.field_times,'$.last_read_at'),0)
          THEN json_object('last_read_at',json_extract(orna_library.field_times,'$.last_read_at'),
                           'submitted_read_at',?,'fields',json(?))
          ELSE excluded.field_times END,
        pdf_generation=CASE WHEN orna_library.payload IS NULL OR excluded.payload IS NULL
          OR json_extract(orna_library.payload,'$.title') IS NOT json_extract(excluded.payload,'$.title')
          OR json_extract(orna_library.payload,'$.url') IS NOT json_extract(excluded.payload,'$.url')
          THEN excluded.pdf_generation ELSE COALESCE(NULLIF(orna_library.pdf_generation,''),orna_library.mutation_id) END
      WHERE ${writeSession
        ?"orna_library.payload IS NULL AND max(orna_library.updated_at,coalesce(json_extract(orna_library.field_times,'$.deleted_at'),0))<?"
        :"orna_library.revision=?"} AND orna_library.mutation_id<>excluded.mutation_id
        AND orna_library.revision<?
        AND (orna_library.payload IS NOT NULL OR excluded.payload IS NULL
          OR json_extract(orna_library.field_times,'$.deleted_at') IS NULL
          OR (json_extract(excluded.payload,'$.kind')='record'
            AND json_extract(excluded.payload,'$.created_at')>json_extract(orna_library.field_times,'$.deleted_at')))
        AND (excluded.payload IS NOT NULL OR orna_library.payload IS NOT NULL
          OR json_extract(orna_library.field_times,'$.deleted_at') IS NULL
          OR json_extract(excluded.field_times,'$.deleted_at')>json_extract(orna_library.field_times,'$.deleted_at'))
        AND (excluded.payload IS NOT NULL OR orna_library.payload IS NULL
          OR json_extract(excluded.field_times,'$.deleted_at') IS NULL
          OR json_extract(orna_library.payload,'$.kind')<>'record'
          OR json_extract(orna_library.payload,'$.created_at')<=json_extract(excluded.field_times,'$.deleted_at'))
      ${writeSession||moveSession?'RETURNING record_key':''}`)
      .bind(userId,c.key,serialize(c.payload),c.mutation_id,now,c.mutation_id,storedTimes(c),userId,MAX_REVISION,userId,...gate.args,
        userId,c.key,c.base_revision,serialize(c.payload),...quota.args,c.last_read_at??null,mutationTimes(c),writeSession?c.payload.created_at:c.base_revision,MAX_REVISION),
    select(db,userId,c.key,quota.args.length?quota:null)
  ];});
  const [mode,stateResult,...results]=await readingBatch(db,userId,resetVersion,[
    modeStatement(db,userId,now),stateStatement(db,userId),...checks,...statements,...(category?.commit??[]),...(staged?.commit??[])
  ]);
  const failure=accessError(mode,stateResult.results[0]);
  if(failure)return failure;
  if(reader&&!results.shift().results[0]?.live)return error(409,'record_unavailable');
  if(writeSession||moveSession){
    const {live,space}=results.shift().results[0];
    if(!live)return error(409,'record_unavailable');
    // Retried creates still acknowledge an existing book, even when the
    // original request already committed the new category name.
    if(category&&!results.shift().results[0]?.available&&(moveSession||!results[2].results[0]?.payload))
      return error(409,category.reason??'category_unavailable');
    if(moveSession)return json({results:[{key:body.changes[0].key,
      status:results[1].results.length?'applied':'conflict'}]});
    const row=results[2].results[0];
    if(!row?.payload&&!space)return error(409,'storage_quota_exceeded');
    if(row&&!row.payload&&!row.plan_quota_blocked)return error(409,'record_unavailable');
    // Keep push statuses but never expose an existing record or private path.
    const {key}=body.changes[0];
    const status=!row?.payload?'quota':results[1].results.length?'applied':'conflict';
    return json({results:[{key,status}]});
  }
  return json({results:body.changes.map((c,i)=>{
    const row=results[i*3+2].results[0]||null;
    const applied=row?.mutation_id===c.mutation_id&&row.payload===serialize(c.payload)&&row.revision===c.base_revision+1&&matchesTimes(row,c);
    const record=deserialize(row);
    const resurrectionBlocked=row?.plan_quota_blocked===1&&row.payload===null&&row.revision===c.base_revision&&
      row.mutation_id!==c.mutation_id&&c.payload?.kind==='record'&&(!record.deleted_at||c.payload.created_at>record.deleted_at);
    return {key:c.key,status:applied?'applied':resurrectionBlocked||!row&&c.base_revision===0&&c.payload!==null?'quota':'conflict',record};
  })});
}
function matchesTimes(row,c){
  const {fields,submitted_read_at}=unpackTimes(row);
  return (submitted_read_at??undefined)===c.last_read_at&&serializeTimes(fields??undefined)===mutationTimes(c);
}
