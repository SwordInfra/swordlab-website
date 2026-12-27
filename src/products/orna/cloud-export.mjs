import {SignJWT,jwtVerify} from 'jose';

export const exportPath='/api/products/orna/data/v1/export';
export const exportPageSize=50;
const lifetime=15*60;
const encoder=new TextEncoder();
const keyPattern=/^[A-Za-z0-9_-]{43}$/;
const digest=async value=>{
  const bytes=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(value)));
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
};
const signingKey=async secret=>new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode('orna-cloud-export-v1:'+secret)));
const binding=session=>digest(['orna-export-session-v1',session.user.id,session.session.id]);
const fence=(db,id)=>db.prepare('SELECT COALESCE((SELECT revision FROM orna_export_state WHERE user_id=?),0) AS revision,COALESCE((SELECT clearing FROM orna_cloud_reset WHERE user_id=?),0) AS clearing').bind(id,id);
const validSession=session=>Boolean(session?.user?.emailVerified&&session.user.id&&session.session?.id);
const invalid=()=>new Error('export_authorization_invalid');

// Server-side password verification bypasses the normal HTTP auth rate limiter.
// Atomically limit export and clear password attempts per owner, across devices and sessions.
export async function allowExportAttempt(db,id,now=Date.now()){
  const since=now-10*60*1000;
  const row=await db.prepare(`INSERT INTO orna_export_state(user_id,attempt_count,attempt_window) VALUES (?,1,?)
    ON CONFLICT(user_id) DO UPDATE SET
      attempt_count=CASE WHEN attempt_window<=? THEN 1 ELSE attempt_count+1 END,
      attempt_window=CASE WHEN attempt_window<=? THEN excluded.attempt_window ELSE attempt_window END
    WHERE attempt_window<=? OR attempt_count<5 RETURNING attempt_count`).bind(id,now,since,since,since).first();
  return !!row;
}
async function sign(secret,claims){
  const {iat,exp,...payload}=claims;
  return new SignJWT(payload).setProtectedHeader({alg:'HS256',typ:'JWT'}).setIssuer('orna-cloud-export').setAudience('orna-cloud-export-v1').setIssuedAt(iat).setExpirationTime(exp).sign(await signingKey(secret));
}
export async function beginExport(db,secret,session,now=Date.now()){
  if(!validSession(session))throw invalid();
  const {revision,clearing}=await fence(db,session.user.id).first();
  if(clearing)throw Error("clear_in_progress");
  const iat=Math.floor(now/1000);
  const claims={owner:await binding(session),revision,section:'catalog',after:'',iat,exp:iat+lifetime};
  return {format:'orna-cloud-metadata',schema_version:1,exported_at:new Date(now).toISOString(),next:await sign(secret,claims)};
}
async function catalogItem(row,id){
  const p=JSON.parse(row.payload);
  if(p.kind==='category')return {key:row.key,payload:{kind:p.kind,id:p.id,name:p.name},updated_at:row.updated_at};
  if(p.kind!=='record'||!['web','online_pdf','local_pdf'].includes(p.source))throw Error('export_unavailable');
  const payload={kind:p.kind,source:p.source,url:p.url,local_id:p.local_id,content_hash:p.content_hash,title:p.title,category_id:p.category_id,reading_status:p.reading_status,created_at:p.created_at};
  const identity=p.source==='online_pdf'?p.url:p.source==='local_pdf'&&p.local_id?'local:'+p.local_id:null;
  return {key:row.key,payload,updated_at:row.updated_at,...(identity?{progress_key:await digest(['orna-progress-v1',id,identity])}:{})};
}
export async function exportPage(db,secret,session,token,now=Date.now()){
  if(!validSession(session)||typeof token!=='string'||token.length>2048)throw invalid();
  let p;
  try{
    ({payload:p}=await jwtVerify(token,await signingKey(secret),{algorithms:['HS256'],issuer:'orna-cloud-export',audience:'orna-cloud-export-v1',currentDate:new Date(now),requiredClaims:['iat','exp']}));
    if(p.owner!==await binding(session)||!Number.isSafeInteger(p.revision)||p.revision<0||!['catalog','progress','reading_activity'].includes(p.section)||!(p.after===''||(p.section==='reading_activity'?/^\d{4}-\d{2}-\d{2}$/.test(p.after):keyPattern.test(p.after)))||p.exp-p.iat!==lifetime||p.iat>Math.floor(now/1000))throw invalid();
  }catch{throw invalid();}
  const id=session.user.id;
  const sql=p.section==='catalog'?'SELECT record_key AS key,payload,updated_at FROM orna_library WHERE user_id=? AND record_key>? AND payload IS NOT NULL ORDER BY record_key LIMIT ?':p.section==='progress'?'SELECT record_key AS key,page,updated_at,operation_at FROM orna_progress WHERE user_id=? AND record_key>? ORDER BY record_key LIMIT ?':'SELECT period AS date,read_seconds FROM orna_reading_summary WHERE user_id=? AND period>? AND length(period)=10 ORDER BY period LIMIT ?';
  // D1 batch is transactional: the fence and page see one snapshot. A later
  // request must see the same monotonic revision, or the entire export fails.
  const [version,page]=await db.batch([fence(db,id),db.prepare(sql).bind(id,p.after,exportPageSize+1)]);
  if(version.results[0].revision!==p.revision)throw Error('export_changed');
  if(version.results[0].clearing)throw Error('clear_in_progress');
  const more=page.results.length>exportPageSize;
  const rows=page.results.slice(0,exportPageSize);
  const items=p.section==='catalog'?await Promise.all(rows.map(row=>catalogItem(row,id))):rows.map(row=>({...row}));
  let next=null;
  if(more||p.section!=='reading_activity'){
    const section=more?p.section:p.section==='catalog'?'progress':'reading_activity',after=more?(rows.at(-1).key??rows.at(-1).date):'';
    next=await sign(secret,{owner:p.owner,revision:p.revision,section,after,iat:p.iat,exp:p.exp});
  }
  return {section:p.section,items,next};
}
