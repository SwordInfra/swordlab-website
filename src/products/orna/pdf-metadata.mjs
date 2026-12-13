import {resetAllowed,syncCondition} from './cloud-reset.mjs';
import {cloudEntitlementsEnabled} from './billing.mjs';
// Independent of full PDF archival preferences. All operations are scoped to
// an authenticated, consented, live PDF catalog record.
const keyPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const LIMIT=128*1024;
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const validCount=n=>Number.isSafeInteger(n)&&n>=1&&n<=10000000;
const live=`SELECT l.revision,l.mutation_id,m.page_count,m.cover_key FROM orna_library l
 JOIN orna_settings s ON s.user_id=l.user_id AND s.sync_mode='orna_cloud'
 JOIN orna_library_state c ON c.user_id=l.user_id
 LEFT JOIN orna_pdf_metadata m ON m.user_id=l.user_id AND m.record_key=l.record_key
 WHERE l.user_id=? AND l.record_key=? AND json_extract(l.payload,'$.source') IN ('local_pdf','online_pdf')`;
const lookup=(db,user,key,commercial,context)=>{const gate=syncCondition(user,Date.now(),commercial,context);return db.prepare(live+' AND ('+gate.sql+')').bind(user,key,...gate.args).first();};
export const publicMetadata=row=>({page_count:row.page_count??null,cover_id:row.cover_key?.slice(-40,-4)??null});
async function jpeg(raw){
  if(typeof raw!=='string'||raw.length>Math.ceil(LIMIT/3)*4)return null;
  try{
    const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
    if(bytes.length<4||bytes.length>LIMIT||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255||bytes.at(-2)!==255||bytes.at(-1)!==217)return null;
    return bytes;
  }catch{return null;}
}
async function removeCandidate(db,bucket,key){
  if(!await db.prepare('SELECT 1 FROM orna_cover_objects o WHERE o.object_key=? AND NOT EXISTS (SELECT 1 FROM orna_pdf_metadata m WHERE m.cover_key=o.object_key)').bind(key).first())return;
  await bucket.delete(key);
  await db.prepare('DELETE FROM orna_cover_objects WHERE object_key=?').bind(key).run();
}
export async function collectCoverGarbage(db,bucket,user=null,now=Date.now()){
  if(!bucket)return;
  for(let i=0;i<16;i++){
    const rows=await db.prepare(`SELECT o.object_key FROM orna_cover_objects o LEFT JOIN orna_pdf_metadata m ON m.cover_key=o.object_key
      WHERE m.cover_key IS NULL AND (o.committed=1 OR o.created_at<?) AND (? IS NULL OR o.user_id=?) LIMIT 80`).bind(now-3600000,user,user).all();
    if(!rows.results.length)return;
    const keys=rows.results.map(r=>r.object_key);
    await bucket.delete(keys);
    await db.prepare('DELETE FROM orna_cover_objects WHERE object_key IN ('+keys.map(()=>'?').join(',')+') AND NOT EXISTS (SELECT 1 FROM orna_pdf_metadata m WHERE m.cover_key=orna_cover_objects.object_key)').bind(...keys).run();
    if(keys.length<80)return;
  }
}
export async function metadataRequest(env,request,user,key,op,context=undefined){
  if(!keyPattern.test(key))return error(404,'not_found');
  if(!user)return error(401,'sign_in_required');
  const db=env.AUTH_DB,bucket=env.ORNA_STORAGE,id=user.id;
  const commercial=cloudEntitlementsEnabled(env);
  if(!await resetAllowed(db,id,context))return error(409,'cloud_reset_required');
  const row=await lookup(db,id,key,commercial,context);
  if(!row)return error(403,'pdf_record_required');
  if(op==='cover'){
    if(request.method!=='GET')return error(405,'method_not_allowed');
    if(!bucket||!row.cover_key)return error(404,'cover_missing');
    const object=await bucket.get(row.cover_key);
    if(!object)return error(404,'cover_missing');
    return new Response(object.body,{headers:{'Content-Type':'image/jpeg','Content-Length':String(object.size),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  }
  if(op||request.method!=='POST')return error(405,'method_not_allowed');
  let body;
  try{
    if(!request.headers.get('content-type')?.startsWith('application/json'))throw Error('json required');
    const reader=request.body?.getReader();if(!reader)throw Error('body required');
    let length=0;const chunks=[];
    try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>180000)throw Error('too large');chunks.push(part.value);}}
    finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    const all=new Uint8Array(length);let offset=0;for(const chunk of chunks){all.set(chunk,offset);offset+=chunk.length;}
    body=JSON.parse(new TextDecoder().decode(all));
  }catch{return error(400,'invalid_request');}
  if(!body||typeof body!=='object'||Array.isArray(body)||!Object.keys(body).length||Object.keys(body).some(k=>!['page_count','cover'].includes(k))||
     ('page_count'in body&&!validCount(body.page_count)))return error(400,'invalid_request');
  const bytes='cover'in body?await jpeg(body.cover):null;
  if('cover'in body&&!bytes)return error(400,'invalid_cover');
  const count=row.page_count==null?body.page_count??null:null;
  if(!count&&(!bytes||row.cover_key))return json(publicMetadata(row));
  if(bytes&&!row.cover_key&&!bucket)return error(503,'cover_storage_unavailable');
  const candidate=bytes&&!row.cover_key?'covers/'+encodeURIComponent(id)+'/'+key+'/'+crypto.randomUUID()+'.jpg':null;
  const gate=syncCondition(id,Date.now(),commercial,context);
  if(candidate){
    const result=await db.prepare(`INSERT INTO orna_cover_objects(object_key,user_id,created_at) SELECT ?,?,? WHERE (${gate.sql})
      AND EXISTS(SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud')`).bind(candidate,id,Date.now(),...gate.args,id).run();
    if(result.meta.changes!==1)return error(409,'cloud_reset_required');
  }
  try{
    if(candidate)await bucket.put(candidate,bytes,{httpMetadata:{contentType:'image/jpeg',cacheControl:'private, no-store'}});
    // Fill missing fields only. A concurrent title/status edit causes retry;
    // a tombstone or disable cannot publish a new cover after deletion.
    const gate=syncCondition(id,Date.now(),commercial,context);
    await db.batch([
      db.prepare(`INSERT INTO orna_pdf_metadata(user_id,record_key,page_count,cover_key,cover_size)
        SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM orna_library l JOIN orna_settings s ON s.user_id=l.user_id
          WHERE l.user_id=? AND l.record_key=? AND l.revision=? AND l.mutation_id=? AND l.payload IS NOT NULL AND s.sync_mode='orna_cloud')
        AND (${gate.sql})
        AND (? IS NULL OR EXISTS(SELECT 1 FROM orna_cover_objects WHERE object_key=? AND committed=0))
        ON CONFLICT(user_id,record_key) DO UPDATE SET page_count=COALESCE(orna_pdf_metadata.page_count,excluded.page_count),
          cover_size=CASE WHEN orna_pdf_metadata.cover_key IS NULL THEN excluded.cover_size ELSE orna_pdf_metadata.cover_size END,
          cover_key=COALESCE(orna_pdf_metadata.cover_key,excluded.cover_key)
        WHERE (orna_pdf_metadata.page_count IS NULL AND excluded.page_count IS NOT NULL)
          OR (orna_pdf_metadata.cover_key IS NULL AND excluded.cover_key IS NOT NULL)`)
        .bind(id,key,count,candidate,candidate?bytes.length:0,id,key,row.revision,row.mutation_id,...gate.args,candidate,candidate),
      db.prepare('UPDATE orna_cover_objects SET committed=1 WHERE object_key=? AND EXISTS (SELECT 1 FROM orna_pdf_metadata WHERE cover_key=?)').bind(candidate,candidate)
    ]);
    const next=await lookup(db,id,key,commercial,context);
    if(candidate&&next?.cover_key!==candidate)await removeCandidate(db,bucket,candidate);
    if(!next)return await resetAllowed(db,id,context)?error(403,'pdf_record_required'):error(409,'cloud_reset_required');
    return json(publicMetadata(next));
  }catch(e){if(candidate)await removeCandidate(db,bucket,candidate).catch(()=>{});throw e;}
}
