import {reserveExternalFolder,reserveExternalUpload,readExternalUpload,checkpointExternalUpload,publishExternalPdf,acquireExternalUpload,externalUploadCurrent,releaseExternalUpload,resetExternalUploadSession,externalUploadEligible,externalUploadPublished,checkpointSourceHash} from './external-pdf-locators.mjs';
import {encryptUploadSession,decryptUploadSession,encryptSourceHash,decryptSourceHash} from './storage-oauth.mjs';
import {advanceSourceHash} from './external-pdf-source-hash.mjs';
import {verifyDriveUpload} from './google-drive-pdf-provider.mjs';

const fail=code=>new Error(code);
const status=(row)=>({status:'uploading',uploadId:row.upload_id,offset:row.acknowledged_bytes});
const snapshot=(input,row)=>{
  if(!row||row.provider!=='google_drive'||row.connection_id!==input.connectionId||row.pdf_generation!==input.pdfGeneration||
    row.settings_version!==input.settingsVersion||row.filename!==input.filename||row.size_bytes!==input.size||row.checksum!==input.checksum)throw fail('pdf_upload_changed');
  return {...input,targetKey:row.target_key};
};
// Trusted service snapshots only. The HTTP layer must derive owner, connection,
// generation and entitlement from authenticated state, not request fields.
export function createDriveUploadService({db,ring,adapter,clock=Date.now}){
  async function existing(input){
    return readExternalUpload(db,input.userId,input.recordKey,input.uploadId);
  }
  async function folder(input){
    const candidate=await adapter.allocateId();
    if(!await externalUploadEligible(db,{...input,targetKey:'pending'},clock()))throw fail('pdf_upload_changed');
    const id=await reserveExternalFolder(db,{...input,folderId:candidate},clock());
    if(!id)throw fail('pdf_upload_changed');
    await adapter.ensureFolder(id);
    if(!await externalUploadEligible(db,{...input,targetKey:'pending'},clock()))throw fail('pdf_upload_changed');
    return id;
  }
  const stored=input=>({status:'stored',uploadId:input.uploadId,offset:input.size});
  async function begin(input){
    if(input?.provider==='google_drive'&&await externalUploadPublished(db,input,clock()))return stored(input);
    if(input?.provider!=='google_drive'||!await externalUploadEligible(db,{...input,targetKey:'pending'},clock()))throw fail('pdf_upload_changed');
    let row=await existing(input);
    if(row){snapshot(input,row);return status(row);}
    // Reserve the folder before creation and the file ID before uploading.
    await folder(input);
    const targetKey=await adapter.allocateId();
    if(!await reserveExternalUpload(db,{...input,targetKey},clock())){
      row=await existing(input);
      snapshot(input,row);
      return status(row);
    }
    return status(await existing(input));
  }
  async function step(input,offset,bytes){
    if(!Number.isSafeInteger(offset)||offset<0||!(bytes instanceof Uint8Array)||bytes.byteLength>8*1024**2||
      offset+bytes.byteLength>input.size)throw fail('pdf_chunk_invalid');
    if(input?.provider!=='google_drive')throw fail('pdf_upload_changed');
    let row=await existing(input);
    if(!row&&await externalUploadPublished(db,input,clock()))return stored(input);
    const b=snapshot(input,row);
    const lease=await acquireExternalUpload(db,b,clock());
    if(!lease)throw fail('pdf_upload_busy_or_changed');
    const op=lease.operation_id;row=lease;
    const current=async()=>{if(!await externalUploadCurrent(db,b,op,clock()))throw fail('pdf_upload_changed');};
    const guarded=async fn=>{await current();const result=await fn();await current();return result;};
    async function checkpoint(next,encryptedSession){
      if(!await checkpointExternalUpload(db,b,{expectedVersion:row.checkpoint_version,offset:next,...(encryptedSession?{encryptedSession}:{})},clock(),op))throw fail('pdf_upload_changed');
      row=await existing(input);
    }
    async function publish(file){
      verifyDriveUpload(file,{fileId:b.targetKey,size:b.size,sha256:b.checksum});
      if(row.source_hashed_bytes!==b.size||row.source_checksum!==b.checksum)throw fail('drive_integrity_mismatch');
      await checkpoint(b.size);
      if(!await publishExternalPdf(db,b,{objectId:file.id,version:file.revisionId,size:file.size,checksum:file.sha256},clock(),op))throw fail('pdf_upload_changed');
      return stored(b);
    }
    try{
      let state,result;
      if(row.encrypted_session){
        const session=await decryptUploadSession(ring.keys,b,row.encrypted_session);
        state={session,fileId:b.targetKey,size:b.size};
        result=await guarded(()=>adapter.queryUpload(state));
        if(result.status==='complete')return await publish(result.file);
        if(result.status==='expired'){
          // A lost final response may mean the immutable target already exists.
          let file;
          try{file=await guarded(()=>adapter.stat(b.targetKey));}
          catch(e){if(e.message!=='drive_object_missing')throw e;}
          if(file)return await publish(file);
          if(!await resetExternalUploadSession(db,b,row.checkpoint_version,op,clock()))throw fail('pdf_upload_changed');
          row=await existing(input);state=null;
        }else if(result.status==='incomplete'){
          if(result.offset>row.source_hashed_bytes)throw fail('pdf_upload_offset_changed');
          if(result.offset<row.acknowledged_bytes)throw fail('pdf_upload_offset_changed');
          if(result.offset!==row.acknowledged_bytes)await checkpoint(result.offset);
        }else throw fail('pdf_upload_changed');
      }
      if(!state){
        // Reconcile an ambiguous start or completion using the same target ID.
        let file;
        try{file=await guarded(()=>adapter.stat(b.targetKey));}
        catch(e){if(e.message!=='drive_object_missing')throw e;}
        if(file)return await publish(file);
        const folderRow=await db.prepare('SELECT folder_id FROM orna_external_pdf_folders WHERE user_id=? AND connection_id=?').bind(b.userId,b.connectionId).first();
        if(!folderRow)throw fail('pdf_upload_changed');
        const started=await guarded(()=>adapter.startUpload({fileId:b.targetKey,folderId:folderRow.folder_id,filename:b.filename,size:b.size}));
        state={session:started.session,fileId:b.targetKey,size:b.size};
        const encrypted=await encryptUploadSession(ring.keys,ring.version,b,started.session);
        await checkpoint(0,encrypted);
      }
      if(offset!==row.acknowledged_bytes||bytes.byteLength===0)return status(row);
      if(offset===0&&(bytes.byteLength<5||new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-'))throw fail('pdf_chunk_invalid');
      if(offset+bytes.length>row.source_hashed_bytes){
        const state= row.source_hash_state?await decryptSourceHash(ring.keys,b,row.source_hash_state):null;
        const next=advanceSourceHash(state,row.source_hashed_bytes,offset,bytes,b.size,b.checksum);
        const encryptedState=await encryptSourceHash(ring.keys,ring.version,b,next.state);
        if(!await checkpointSourceHash(db,b,{...next,expectedVersion:row.checkpoint_version,encryptedState},op,clock()))throw fail('pdf_upload_changed');
        row=await existing(input);
      }
      result=await guarded(()=>adapter.uploadChunk(state,offset,bytes));
      if(result.status==='complete')return await publish(result.file);
      if(result.status==='expired')return status(row); // next request reconciles
      if(result.status!=='incomplete'||result.offset<offset||result.offset>offset+bytes.byteLength)throw fail('pdf_upload_offset_changed');
      await checkpoint(result.offset);
      return status(row);
    }finally{await releaseExternalUpload(db,b,op);}
  }
  return Object.freeze({begin,step});
}
