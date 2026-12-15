// Server-only Drive transport. Callers own the durable account/record locator,
// upload checkpoint, entitlement checks and final publication CAS. Never expose
// resumable session URLs or OAuth credentials to the client.
const api='https://www.googleapis.com/drive/v3/files';
const upload='https://www.googleapis.com/upload/drive/v3/files';
const fields='id,name,mimeType,size,sha256Checksum,version,headRevisionId,trashed,appProperties';
const limit=1024**3,chunkLimit=8*1024**2,alignment=256*1024;
const fail=code=>new Error(code);
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(id);
const validSize=size=>Number.isSafeInteger(size)&&size>0&&size<=limit;
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const url=(base,params={})=>base+'?'+new URLSearchParams(params);
const fileUrl=id=>{
  if(!validId(id))throw fail('drive_object_invalid');
  return api+'/'+encodeURIComponent(id);
};
function sessionUrl(value){
  try{
    const u=new URL(value);
    if(u.origin!=='https://www.googleapis.com'||u.pathname!=='/upload/drive/v3/files'||
      u.username||u.password||u.hash||u.href.length>8192||u.searchParams.get('uploadType')!=='resumable'||
      u.searchParams.getAll('upload_id').length!==1||!u.searchParams.get('upload_id')||
      u.searchParams.getAll('uploadType').length!==1)throw Error();
    return u.href;
  }catch{throw fail('drive_session_invalid');}
}
async function json(response){
  const reader=response.body?.getReader();
  if(!reader)throw fail('drive_response_invalid');
  let size=0,body='';
  const decoder=new TextDecoder('utf-8',{fatal:true});
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536)throw Error();body+=decoder.decode(value,{stream:true});}
    return JSON.parse(body+decoder.decode());
  }catch{throw fail('drive_response_invalid');}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function error(response){
  const status=response.status;
  let data;
  try{data=await json(response);}catch{}
  const reasons=data?.error?.errors;
  const has=reason=>Array.isArray(reasons)&&reasons.some(e=>e?.reason===reason);
  if(status===401)throw fail('storage_authorization_required');
  if(status===404)throw fail('drive_object_missing');
  if(status===403&&has('storageQuotaExceeded'))throw fail('drive_quota_exceeded');
  if(status===429||status===403&&(has('rateLimitExceeded')||has('userRateLimitExceeded')))throw fail('drive_rate_limited');
  if(status===403)throw fail('drive_permission_denied');
  if(status===409)throw fail('drive_object_conflict');
  if(status===416)throw fail('drive_range_invalid');
  throw fail('drive_unavailable');
}
function validateFile(data,id,connectionId,kind='pdf'){
  const mime=kind==='folder'?'application/vnd.google-apps.folder':'application/pdf';
  if(!data||data.id!==id||data.trashed!==false||data.mimeType!==mime||data.appProperties?.orna_connection!==connectionId||
    data.appProperties?.orna_kind!==kind||typeof data.name!=='string')throw fail('drive_object_mismatch');
  if(kind==='folder')return {id,name:data.name};
  const size=Number(data.size);
  if(typeof data.size!=='string'||!/^\d+$/.test(data.size)||!validSize(size)||typeof data.version!=='string'||!/^\d+$/.test(data.version)||
    !validId(data.headRevisionId)||(data.sha256Checksum!==undefined&&!sha(data.sha256Checksum)))throw fail('drive_response_invalid');
  return {id,name:data.name,size,version:data.version,revisionId:data.headRevisionId,sha256:data.sha256Checksum??null};
}
export function verifyDriveUpload(file,expected){
  if(!file||!validId(expected?.fileId)||!validSize(expected.size)||!sha(expected.sha256)||
    !validId(file.revisionId)||file.id!==expected.fileId||file.size!==expected.size||file.sha256!==expected.sha256)throw fail('drive_integrity_mismatch');
  return file;
}
export function createGoogleDrivePdfProvider({connectionId,getAccess,isCurrent,fetcher=fetch}){
  if(typeof connectionId!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(connectionId)||typeof getAccess!=='function'||typeof isCurrent!=='function')throw fail('storage_connection_invalid');
  const marker=kind=>({orna_connection:connectionId,orna_kind:kind});
  async function request(target,options={}){
    const access=await getAccess();
    if(typeof access?.accessToken!=='string'||!access.accessToken||!Number.isSafeInteger(access.version)||access.version<1||!await isCurrent(access.version))throw fail('storage_connection_changed');
    const headers=new Headers(options.headers);headers.set('Authorization','Bearer '+access.accessToken);
    // Redirects are never followed with credentials or session capabilities.
    // A resumable 308 is returned to the caller, not treated as a redirect.
    let response;
    const {resumable,...init}=options;
    try{response=await fetcher(target,{...init,headers,redirect:resumable?'manual':'error',signal:AbortSignal.timeout(30000)});}
    catch{throw fail('drive_unavailable');}
    if(!await isCurrent(access.version)){await response.body?.cancel();throw fail('storage_connection_changed');}
    return response;
  }
  async function stat(id,kind='pdf'){
    const r=await request(url(fileUrl(id),{fields}));
    if(!r.ok)return error(r);
    return validateFile(await json(r),id,connectionId,kind);
  }
  async function allocateId(){
    const r=await request(url(api+'/generateIds',{count:'1',space:'drive',type:'files'}));
    if(!r.ok)return error(r);
    const data=await json(r);
    if(!Array.isArray(data.ids)||data.ids.length!==1||!validId(data.ids[0]))throw fail('drive_response_invalid');
    return data.ids[0];
  }
  async function ensureFolder(id){
    if(!validId(id))throw fail('drive_object_invalid');
    const r=await request(url(api,{fields}),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,name:'Orna',mimeType:'application/vnd.google-apps.folder',appProperties:marker('folder')})});
    if(r.status===409){await r.body?.cancel();return stat(id,'folder');}
    if(!r.ok)return error(r);
    return validateFile(await json(r),id,connectionId,'folder');
  }
  async function startUpload({fileId,folderId,filename,size}={}){
    if(!validId(fileId)||!validId(folderId)||!validSize(size)||typeof filename!=='string'||!filename.length||filename.length>255||/[\u0000-\u001f\u007f]/.test(filename))throw fail('drive_object_invalid');
    const r=await request(url(upload,{uploadType:'resumable',keepRevisionForever:'true',fields}),{method:'POST',
      headers:{'Content-Type':'application/json','X-Upload-Content-Type':'application/pdf','X-Upload-Content-Length':String(size)},
      body:JSON.stringify({id:fileId,parents:[folderId],name:filename,mimeType:'application/pdf',appProperties:marker('pdf')})});
    if(!r.ok)return error(r);
    const location=r.headers.get('Location');await r.body?.cancel();
    return {session:sessionUrl(location),fileId,size};
  }
  async function uploadResponse(r,state,maxOffset){
    if(r.status===308){
      const range=r.headers.get('Range');await r.body?.cancel();
      const match=range===null?null:/^bytes=0-(\d+)$/.exec(range);
      const offset=match?Number(match[1])+1:0;
      if((range!==null&&!match)||!Number.isSafeInteger(offset)||offset<0||offset>=state.size||offset>maxOffset)throw fail('drive_response_invalid');
      return {status:'incomplete',offset};
    }
    if(r.status===404){await r.body?.cancel();return {status:'expired'};}
    if(r.status!==200&&r.status!==201)return error(r);
    const file=validateFile(await json(r),state.fileId,connectionId);
    if(maxOffset!==state.size||file.size!==state.size)throw fail('drive_integrity_mismatch');
    return {status:'complete',file};
  }
  function validateState(state){
    if(!validId(state?.fileId)||!validSize(state.size))throw fail('drive_session_invalid');
    return sessionUrl(state.session);
  }
  async function uploadChunk(state,offset,bytes){
    const target=validateState(state);
    if(!(bytes instanceof Uint8Array)||!bytes.byteLength||bytes.byteLength>chunkLimit||!Number.isSafeInteger(offset)||offset<0||
      offset+bytes.byteLength>state.size||(offset+bytes.byteLength!==state.size&&bytes.byteLength%alignment!==0))throw fail('drive_chunk_invalid');
    const r=await request(target,{method:'PUT',resumable:true,headers:{'Content-Type':'application/pdf','Content-Length':String(bytes.byteLength),
      'Content-Range':'bytes '+offset+'-'+(offset+bytes.byteLength-1)+'/'+state.size},body:bytes});
    return uploadResponse(r,state,offset+bytes.byteLength);
  }
  async function queryUpload(state){
    const target=validateState(state);
    return uploadResponse(await request(target,{method:'PUT',resumable:true,headers:{'Content-Length':'0','Content-Range':'bytes */'+state.size}}),state,state.size);
  }
  async function read(id,{start,end,size,revisionId,sha256}={}){
    if(!validSize(size)||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>=size||
      !validId(revisionId)||!sha(sha256))throw fail('drive_range_invalid');
    const meta=await stat(id);
    if(meta.size!==size||meta.revisionId!==revisionId||meta.sha256!==sha256)throw fail('drive_object_changed');
    const r=await request(url(fileUrl(id)+'/revisions/'+encodeURIComponent(revisionId),{alt:'media'}),{headers:{Range:'bytes='+start+'-'+end,'Accept-Encoding':'identity'}});
    if(!r.ok)return error(r);
    const entire=start===0&&end===size-1;
    const validRange=r.status===206&&r.headers.get('Content-Range')==='bytes '+start+'-'+end+'/'+size;
    const validFull=entire&&r.status===200&&!r.headers.has('Content-Range');
    if((!validRange&&!validFull)||
      r.headers.get('Content-Length')!==String(end-start+1)||!r.body||
      (r.headers.has('Content-Encoding')&&r.headers.get('Content-Encoding')!=='identity')){
      await r.body?.cancel();throw fail('drive_response_invalid');
    }
    // Construct a minimal private response; never relay arbitrary Drive headers.
    let remaining=end-start+1;
    const body=r.body.pipeThrough(new TransformStream({transform(chunk,controller){
      remaining-=chunk.byteLength;if(remaining<0)throw fail('drive_response_invalid');controller.enqueue(chunk);
    },flush(){if(remaining!==0)throw fail('drive_response_invalid');}}));
    return new Response(body,{status:206,headers:{'Content-Type':'application/pdf','Cache-Control':'private, no-store','Content-Length':String(end-start+1),
      'Content-Range':'bytes '+start+'-'+end+'/'+size,'Accept-Ranges':'bytes'}});
  }
  return Object.freeze({id:'google_drive',allocateId,ensureFolder,startUpload,uploadChunk,queryUpload,stat,read});
}
