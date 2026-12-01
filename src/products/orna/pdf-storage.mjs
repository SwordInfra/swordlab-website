import {SignJWT,jwtVerify} from 'jose';
import {digest,extensionPrincipalByHash} from '../../shared/auth/extension.mjs';

const LIMIT=32*1024*1024;
const STALE=60*60*1000;
const encoder=new TextEncoder();
const keyPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
const error=(status,code)=>json({error:code},status);
export function pdfFilename(title){
  const value=title.replace(/\.pdf$/i,'').replace(/[\/\\\x00-\x1f\x7f]/g,'_').trim().replace(/^\.+$/,'');
  let name='';
  for(const c of value){if(encoder.encode(name+c).length>240)break;name+=c;}
  return (name||'Untitled')+'.pdf';
}
async function access(db,user,key){
  const row=await db.prepare(`SELECT s.sync_mode,s.store_online_pdfs,s.updated_at AS settings_version,l.payload,l.revision,l.mutation_id,
    p.object_key,p.filename FROM orna_settings s
    LEFT JOIN orna_library l ON l.user_id=s.user_id AND l.record_key=?
    LEFT JOIN orna_pdf_storage p ON p.user_id=l.user_id AND p.record_key=l.record_key
    WHERE s.user_id=?`).bind(key,user).first();
  if(row?.sync_mode!=='orna_cloud'||row.store_online_pdfs!==1)return {failure:error(409,'pdf_storage_inactive')};
  const consent=await db.prepare('SELECT consent_version FROM orna_library_state WHERE user_id=?').bind(user).first();
  if(!consent||row.payload===undefined)return {failure:error(403,'pdf_record_required')};
  if(!row.payload)return {failure:error(row.revision?404:403,'pdf_record_required')};
  const payload=JSON.parse(row.payload);
  if(payload.kind!=='record'||payload.source!=='online_pdf')return {failure:error(403,'online_pdf_required')};
  return {...row,desired:pdfFilename(payload.title)};
}
const candidateKey=(user,key,name)=>encodeURIComponent(user)+'/'+key+'/'+crypto.randomUUID()+'/'+name;
async function removeObject(db,bucket,key){
  // Only unreferenced objects are ever removed; object keys are never reused.
  const row=await db.prepare('SELECT object_key FROM orna_pdf_storage WHERE object_key=?').bind(key).first();
  if(row)return;
  await bucket.delete(key);
  await db.prepare('DELETE FROM orna_pdf_objects WHERE object_key=?').bind(key).run();
}
export async function collectPdfGarbage(db,bucket,user=null,now=Date.now()){
  if(!bucket)return;
  // Repair missed tombstone cleanup, then collect unreferenced objects.
  await db.prepare(`DELETE FROM orna_pdf_storage WHERE (? IS NULL OR user_id=?)
    AND EXISTS (SELECT 1 FROM orna_library l WHERE l.user_id=orna_pdf_storage.user_id
      AND l.record_key=orna_pdf_storage.record_key AND l.payload IS NULL)`).bind(user,user).run();
  for(let batch=0;batch<(user?64:16);batch++){
    const result=await db.prepare(`SELECT o.object_key FROM orna_pdf_objects o
    LEFT JOIN orna_pdf_storage p ON p.object_key=o.object_key
    WHERE p.object_key IS NULL AND (o.committed=1 OR o.created_at<?)
    AND (? IS NULL OR o.user_id=?) ORDER BY o.created_at LIMIT 80`).bind(now-STALE,user,user).all();
    const keys=result.results.map(row=>row.object_key);
    if(!keys.length)return;
    // Superseded committed keys cannot become live again. Pending keys are
    // eligible only after the maximum in-flight grace period.
    await bucket.delete(keys);
    await db.prepare('DELETE FROM orna_pdf_objects WHERE object_key IN ('+keys.map(()=>'?').join(',')+') AND NOT EXISTS (SELECT 1 FROM orna_pdf_storage p WHERE p.object_key=orna_pdf_objects.object_key)').bind(...keys).run();
    if(keys.length<80)return;
  }
}
async function replaceObject(db,bucket,user,key,row,bytes){
  const candidate=candidateKey(user,key,row.desired);
  await db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES (?,?,?,?)').bind(candidate,user,key,Date.now()).run();
  try{
    await bucket.put(candidate,bytes,{httpMetadata:{contentType:'application/pdf'}});
    // Compare both catalog revision and the previously observed pointer.
    // A stale upload or rename cannot replace a newer file or resurrect a deletion.
    const [write]=await db.batch([
      db.prepare(`INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename)
        SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM orna_library l JOIN orna_settings s ON s.user_id=l.user_id
          WHERE l.user_id=? AND l.record_key=? AND l.revision=? AND l.mutation_id=? AND s.updated_at=? AND l.payload IS NOT NULL
          AND s.sync_mode='orna_cloud' AND s.store_online_pdfs=1)
        AND ((? IS NULL AND NOT EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND record_key=?))
          OR EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND record_key=? AND object_key=?))
        ON CONFLICT(user_id,record_key) DO UPDATE SET object_key=excluded.object_key,filename=excluded.filename
        WHERE orna_pdf_storage.object_key=?`).bind(user,key,candidate,row.desired,user,key,row.revision,row.mutation_id,row.settings_version,row.object_key??null,user,key,user,key,row.object_key??null,row.object_key??null),
      db.prepare('UPDATE orna_pdf_objects SET committed=1 WHERE object_key=? AND EXISTS (SELECT 1 FROM orna_pdf_storage WHERE object_key=?)').bind(candidate,candidate)
    ]);
    if(write.meta.changes!==1){await removeObject(db,bucket,candidate);return false;}
    if(row.object_key)await removeObject(db,bucket,row.object_key).catch(()=>{});
    return true;
  }catch(error){
    // A lost D1 response may have committed; never delete a live pointer.
    await removeObject(db,bucket,candidate).catch(()=>{});
    throw error;
  }
}
async function reconcile(db,bucket,user,key){
  const row=await access(db,user,key);
  if(row.failure||!row.object_key)return row;
  if(row.filename!==row.desired){
    const old=await bucket.get(row.object_key);
    if(old)await replaceObject(db,bucket,user,key,row,old.body);
    return access(db,user,key);
  }
  return row;
}
export async function onPdfLibraryMutation(db,bucket,user,results){
  if(!bucket)return;
  for(const result of results){
    if(result.status!=='applied')continue;
    if(result.record?.payload===null){
      await db.prepare(`DELETE FROM orna_pdf_storage WHERE user_id=? AND record_key=?
        AND EXISTS (SELECT 1 FROM orna_library WHERE user_id=? AND record_key=? AND payload IS NULL)`).bind(user,result.key,user,result.key).run();
    }else if(result.record?.payload?.source==='online_pdf'){
      await reconcile(db,bucket,user,result.key).catch(()=>{});
    }
  }
  await collectPdfGarbage(db,bucket,user);
}
async function readPdf(request){
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/pdf')return null;
  if(Number(request.headers.get('content-length'))>LIMIT)return null;
  const reader=request.body?.getReader();if(!reader)return null;
  const chunks=[];let length=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>LIMIT)return null;chunks.push(value);}
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  if(length<5||String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-')return null;
  return bytes;
}
const ticketKey=secret=>encoder.encode('orna-pdf-read-v1:'+secret);
async function ticketUser(env,request,key){
  const ticket=new URL(request.url).searchParams.get('ticket');
  if(!ticket||ticket.length>2048)return null;
  try{
    const {payload}=await jwtVerify(ticket,ticketKey(env.BETTER_AUTH_SECRET),{algorithms:['HS256'],issuer:'swordlab-orna-pdf',audience:'orna-pdf-reader'});
    if(payload.key!==key||typeof payload.session!=='string')return null;
    const user=await extensionPrincipalByHash(env.AUTH_DB,payload.session);
    return user?.id===payload.sub?user:null;
  }catch{return null;}
}
function parseRange(raw,size){
  if(!raw)return null;
  const match=/^bytes=(\d*)-(\d*)$/.exec(raw);
  if(!match||!match[1]&&!match[2]||size===0)return false;
  const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));
  const end=match[1]&&match[2]?Math.min(size-1,Number(match[2])):size-1;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||start>end)return false;
  return {offset:start,length:end-start+1};
}
async function content(bucket,row,request){
  if(!row.object_key)return error(404,'pdf_missing');
  const head=await bucket.head(row.object_key);if(!head)return error(404,'pdf_missing');
  const headers=new Headers({'Content-Type':'application/pdf','Content-Disposition':"inline; filename*=UTF-8''"+encodeURIComponent(row.desired).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)), 'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes','X-Robots-Tag':'noindex, nofollow'});
  const range=parseRange(request.headers.get('range'),head.size);
  if(range===false){headers.set('Content-Range','bytes */'+head.size);return new Response(null,{status:416,headers});}
  headers.set('Content-Length',String(range?.length??head.size));
  if(range)headers.set('Content-Range',`bytes ${range.offset}-${range.offset+range.length-1}/${head.size}`);
  if(request.method==='HEAD')return new Response(null,{status:range?206:200,headers});
  const object=await bucket.get(row.object_key,range?{range}:undefined);
  if(!object)return error(404,'pdf_missing');
  return new Response(object.body,{status:range?206:200,headers});
}
export async function pdfRequest(env,request,key,op,user,token){
  if(!keyPattern.test(key))return error(404,'not_found');
  const method=request.method;
  if(op==='content'&&!user)user=await ticketUser(env,request,key);
  if(!user)return error(401,'sign_in_required');
  const db=env.AUTH_DB,bucket=env.ORNA_STORAGE;
  if(!bucket)return error(503,'pdf_storage_unavailable');
  if(op==='content'){
    if(!['GET','HEAD'].includes(method))return error(405,'method_not_allowed');
    const row=await access(db,user.id,key);
    return row.failure||content(bucket,row,request);
  }
  if(op==='open'){
    if(method!=='POST'||!token)return error(405,'method_not_allowed');
    const row=await access(db,user.id,key);
    if(row.failure)return row.failure;
    if(!row.object_key||!await bucket.head(row.object_key))return error(404,'pdf_missing');
    const ticket=await new SignJWT({key,session:await digest(token)}).setProtectedHeader({alg:'HS256'})
      .setIssuer('swordlab-orna-pdf').setAudience('orna-pdf-reader').setSubject(user.id).setIssuedAt().setExpirationTime('2h').sign(ticketKey(env.BETTER_AUTH_SECRET));
    const url=new URL('/api/orna/v1/pdf/'+key+'/content',request.url);url.searchParams.set('ticket',ticket);
    return json({url:url.href});
  }
  if(op)return error(404,'not_found');
  if(!['GET','PUT'].includes(method))return error(405,'method_not_allowed');
  let row=await reconcile(db,bucket,user.id,key);if(row.failure)return row.failure;
  if(row.object_key&&await bucket.head(row.object_key)){
    if(row.filename!==row.desired)return error(409,'pdf_rename_pending');
    return json({status:'stored'});
  }
  if(method==='GET')return json({status:'missing'});
  const bytes=await readPdf(request);if(!bytes)return error(400,'invalid_pdf');
  if(!await replaceObject(db,bucket,user.id,key,row,bytes)){
    row=await access(db,user.id,key);if(row.failure)return row.failure;
    if(!row.object_key||!await bucket.head(row.object_key))return error(409,'pdf_retry');
  }
  return json({status:'stored'});
}
