import {readingBatch,readingSnapshot} from './reading-reset.mjs';
import {cloudAccessCondition} from './cloud-retention.mjs';
import {readingGuard} from './reading-guard.mjs';
import {modeStatement} from './settings.mjs';

export const annotationBytes=32*1024;
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const invalid=()=>error(400,'invalid_request');
const tooLarge=()=>error(413,'annotations_too_large');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const exact=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k));

function validRect(rect){
  if(!Array.isArray(rect)||rect.length!==5)return false;
  const [page,x1,y1,x2,y2]=rect;
  return Number.isInteger(page)&&page>=1&&page<=10000000&&
    [x1,y1,x2,y2].every(n=>Number.isFinite(n)&&Math.abs(n)<=1e7)&&x1<x2&&y1<y2;
}

function validate(body){
  if(!exact(body,['version','items','fingerprint'])||!Number.isSafeInteger(body.version)||
    body.version<0||body.version>=Number.MAX_SAFE_INTEGER||typeof body.fingerprint!=='string'||
    !/^[a-f0-9]{16,128}$/i.test(body.fingerprint)||!Array.isArray(body.items))return invalid();
  if(body.items.length>100)return tooLarge();
  const ids=new Set();
  for(const item of body.items){
    if(!exact(item,['id','color','rects'])||typeof item.id!=='string'||!uuid.test(item.id)||
      ids.has(item.id.toLowerCase())||!Number.isInteger(item.color)||item.color<0||item.color>3||
      !Array.isArray(item.rects)||!item.rects.length)return invalid();
    if(item.rects.length>512)return tooLarge();
    if(!item.rects.every(validRect))return invalid();
    ids.add(item.id.toLowerCase());
  }
  return null;
}

const live=`user_id=? AND record_key=? AND json_extract(payload,'$.kind')='record'
  AND json_extract(payload,'$.source') IN ('online_pdf','local_pdf')`;

export async function annotationsRequest(db,userId,key,createdAt,body,resetVersion,reader=null){
  const write=body!==undefined;
  if(reader&&write)return error(403,'read_only');
  if(!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(key))return invalid();
  if((createdAt!==null||write)&&(!Number.isSafeInteger(Number(createdAt))||Number(createdAt)<0||
    String(Number(createdAt))!==createdAt))return invalid();
  const now=Date.now();
  const statements=[modeStatement(db,userId,now)];
  if(write){
    const failure=validate(body);
    if(failure)return failure;
    const next=JSON.stringify({version:body.version+1,items:body.items,fingerprint:body.fingerprint.toLowerCase()});
    if(new TextEncoder().encode(next).length>annotationBytes)return tooLarge();
    const gate=cloudAccessCondition(userId,now);
    // The CAS updates only annotations. Metadata edits have their own revision
    // and a re-added URL must not accept pending writes from its old lifetime.
    statements.push(db.prepare(`UPDATE orna_library SET annotations=? WHERE ${live}
      AND json_extract(payload,'$.created_at')=?
      AND COALESCE(json_extract(annotations,'$.version'),0)=?
      AND (annotations IS NULL OR json_extract(annotations,'$.fingerprint')=?)
      AND EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud')
      AND (${gate.sql}) RETURNING 1 AS applied`).bind(next,userId,key,Number(createdAt),body.version,body.fingerprint.toLowerCase(),userId,...gate.args));
  }
  // Read back in the same transaction, including the winner on a CAS miss.
  const guard=readingGuard(userId,reader,now);
  statements.push(db.prepare(`SELECT annotations,json_extract(payload,'$.created_at') AS created_at
    FROM orna_library WHERE ${live} AND (${guard.sql})`).bind(userId,key,...guard.args));
  const results=await (write?readingBatch:readingSnapshot)(db,userId,resetVersion,statements);
  if(results[0].results[0]?.sync_mode!=='orna_cloud')return error(409,'sync_mode_inactive');
  const row=results.at(-1).results[0];
  if(!row)return error(404,'annotations_not_found');
  if(createdAt!==null&&Number(createdAt)!==row.created_at)return error(409,'annotations_record_changed');
  const current=row.annotations===null?{version:0,items:[],fingerprint:null}:JSON.parse(row.annotations);
  if(write&&!results[1].results.length){
    if(current.fingerprint!==null&&current.fingerprint!==body.fingerprint.toLowerCase())return error(409,'annotations_fingerprint_mismatch');
    return json({error:'annotations_conflict',...current},409);
  }
  return json(current);
}
