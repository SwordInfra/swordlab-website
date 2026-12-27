import {effectivePlanSql} from './billing.mjs';
import {providerSelectionFence} from './pdf-provider-selection.mjs';

// All arguments are trusted server-side snapshots, not direct client input.
// The service must verify the source digest and provider result before publish,
// encrypt resumable session capabilities, and serialize remote chunk writes.
// This module never invokes a provider or deletes user-owned remote files.
const validText=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max;
const validCounter=n=>Number.isSafeInteger(n)&&n>=0;
const providerValid=p=>p==='google_drive'||p==='dropbox';
const sha=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const envelope=v=>typeof v==='string'&&v.length<=11000&&/^v[1-9][0-9]{0,5}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{23,10944}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v);
const validBase=b=>validText(b?.userId,1024)&&id(b.recordKey)&&providerValid(b.provider)&&id(b.connectionId)&&
  Number.isSafeInteger(b.connectionVersion)&&b.connectionVersion>0&&validCounter(b.settingsVersion)&&validText(b.pdfGeneration,128)&&
  uuid(b.uploadId)&&validText(b.targetKey,1024)&&validText(b.filename,255)&&Number.isSafeInteger(b.size)&&b.size>0&&b.size<=1024**3&&sha(b.checksum);
const connectionFence=(b,now)=>providerSelectionFence(b.userId,b.provider,{provider:b.provider,connectionId:b.connectionId,version:b.connectionVersion},now);
function gate(b,now){
  const connection=connectionFence(b,now);
  const device=b.deviceScope===undefined?{sql:'1',args:[]}:
    {sql:`EXISTS(SELECT 1 FROM orna_device_session d JOIN user u ON u.id=d.user_id
      WHERE d.id=? AND d.user_id=? AND d.client_id=? AND d.lease_expires_at>? AND u.emailVerified=1)
      AND (NOT EXISTS(SELECT 1 FROM orna_membership_cutover WHERE id=1)
        OR EXISTS(SELECT 1 FROM orna_memberships WHERE user_id=?))`,
      args:[b.deviceScope.startsWith('device:')?b.deviceScope.slice(7):'',b.userId,b.clientId,now,b.userId]};
  return {sql:`EXISTS(SELECT 1 FROM orna_library l JOIN orna_settings s ON s.user_id=l.user_id
    JOIN orna_library_state c ON c.user_id=l.user_id
    WHERE l.user_id=? AND l.record_key=? AND l.payload IS NOT NULL AND json_extract(l.payload,'$.kind')='record'
    AND COALESCE(NULLIF(l.pdf_generation,''),l.mutation_id)=? AND s.updated_at=? AND s.sync_mode='orna_cloud'
    AND s.pdf_storage_provider=? AND c.consent_version=1
    AND ((json_extract(l.payload,'$.source')='online_pdf' AND s.store_online_pdfs=1)
      OR (json_extract(l.payload,'$.source')='local_pdf' AND s.sync_local_pdfs=1)))
    AND (${effectivePlanSql})='pro' AND (${connection.sql}) AND (${device.sql})
    AND NOT EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=? AND (clearing=1 OR (cleared_at IS NOT NULL AND reset_version<>?)))`,
    args:[b.userId,b.recordKey,b.pdfGeneration,b.settingsVersion,b.provider,b.userId,now,...connection.args,...device.args,b.userId,b.resetVersion??0]};
}
const match='user_id=? AND record_key=? AND upload_id=? AND provider=? AND connection_id=? AND target_key=? AND filename=? AND size_bytes=? AND checksum=? AND pdf_generation=? AND settings_version=?';
const matchArgs=b=>[b.userId,b.recordKey,b.uploadId,b.provider,b.connectionId,b.targetKey,b.filename,b.size,b.checksum,b.pdfGeneration,b.settingsVersion];
const operationFence=(operationId,now)=>operationId?{sql:'operation_id=? AND operation_until>?',args:[operationId,now]}:{sql:'(operation_until IS NULL OR operation_until<=?)',args:[now]};
const missing='NOT EXISTS(SELECT 1 FROM orna_pdf_locations WHERE user_id=? AND record_key=?)';

export async function reserveExternalFolder(db,b,now=Date.now()){
  if(b?.provider!=='google_drive'||!validText(b.userId,1024)||!id(b.connectionId)||!validText(b.folderId,256)||!validCounter(now))return null;
  const fence=connectionFence(b,now);
  const [,result]=await db.batch([
    db.prepare(`INSERT INTO orna_external_pdf_folders(user_id,provider,connection_id,folder_id)
      SELECT ?,?,?,? WHERE ${fence.sql} ON CONFLICT(connection_id) DO NOTHING`).bind(b.userId,b.provider,b.connectionId,b.folderId,...fence.args),
    db.prepare(`SELECT folder_id FROM orna_external_pdf_folders WHERE user_id=? AND provider=? AND connection_id=? AND ${fence.sql}`)
      .bind(b.userId,b.provider,b.connectionId,...fence.args)
  ]);
  return result.results?.[0]?.folder_id??null;
}
export async function reserveExternalUpload(db,b,now=Date.now()){
  if(!validBase(b)||!validCounter(now))return false;
  const allowed=gate(b,now);
  const result=await db.prepare(`INSERT INTO orna_external_pdf_uploads(user_id,record_key,upload_id,provider,connection_id,target_key,filename,size_bytes,checksum,pdf_generation,settings_version,created_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${allowed.sql} AND ${missing}
    ON CONFLICT DO NOTHING`).bind(...matchArgs(b),now,...allowed.args,b.userId,b.recordKey).run();
  return result.meta.changes===1;
}
export async function readExternalUpload(db,user,record,upload){
  if(!validText(user,1024)||!id(record)||!uuid(upload))return null;
  return db.prepare('SELECT * FROM orna_external_pdf_uploads WHERE user_id=? AND record_key=? AND upload_id=?').bind(user,record,upload).first();
}
export async function checkpointExternalUpload(db,b,step,now=Date.now(),operationId=null){
  if(!validBase(b)||!validCounter(now)||!Number.isSafeInteger(step?.expectedVersion)||step.expectedVersion<1||
    !validCounter(step.offset)||step.offset>b.size||
    (step.encryptedSession!==undefined&&!envelope(step.encryptedSession)))return false;
  const allowed=gate(b,now),operation=operationFence(operationId,now);
  const changed=await db.prepare(`UPDATE orna_external_pdf_uploads SET acknowledged_bytes=?,encrypted_session=COALESCE(?,encrypted_session),
    checkpoint_version=checkpoint_version+1 WHERE ${match} AND checkpoint_version=? AND acknowledged_bytes<=?
    AND ${allowed.sql} AND ${missing} AND ${operation.sql}`).bind(step.offset,step.encryptedSession??null,...matchArgs(b),step.expectedVersion,step.offset,...allowed.args,b.userId,b.recordKey,...operation.args).run();
  return changed.meta.changes===1;
}
export async function publishExternalPdf(db,b,file,now=Date.now(),operationId=null){
  if(!validBase(b)||!validCounter(now)||!validText(file?.objectId,1024)||!validText(file.version,256)||file.size!==b.size||file.checksum!==b.checksum||
    (b.provider==='google_drive'&&file.objectId!==b.targetKey))return false;
  const allowed=gate(b,now);
  const operation=operationFence(operationId,now);
  const exact='user_id=? AND record_key=? AND provider=? AND connection_id=? AND object_id=? AND object_version=? AND size_bytes=? AND checksum=? AND upload_id=?';
  const exactArgs=[b.userId,b.recordKey,b.provider,b.connectionId,file.objectId,file.version,b.size,b.checksum,b.uploadId];
  const [, ,result]=await db.batch([
    db.prepare(`INSERT INTO orna_external_pdf_locations(user_id,record_key,provider,connection_id,object_id,object_version,filename,size_bytes,checksum,upload_id)
      SELECT user_id,record_key,provider,connection_id,?,?,filename,size_bytes,checksum,upload_id
      FROM orna_external_pdf_uploads WHERE ${match} AND acknowledged_bytes=size_bytes AND (provider<>'google_drive' OR (source_hashed_bytes=size_bytes AND source_checksum=checksum)) AND ${allowed.sql} AND ${missing} AND ${operation.sql}
      ON CONFLICT DO NOTHING`).bind(file.objectId,file.version,...matchArgs(b),...allowed.args,b.userId,b.recordKey,...operation.args),
    db.prepare(`DELETE FROM orna_external_pdf_uploads WHERE ${match} AND EXISTS(SELECT 1 FROM orna_external_pdf_locations WHERE ${exact})`)
      .bind(...matchArgs(b),...exactArgs),
    db.prepare(`SELECT 1 AS published FROM orna_external_pdf_locations WHERE ${exact} AND ${allowed.sql}`).bind(...exactArgs,...allowed.args)
  ]);
  return result.results?.[0]?.published===1;
}

// The lease covers one bounded foreground operation. Remote requests must
// finish well within this duration, and always reconcile after interruption.
export async function acquireExternalUpload(db,b,now=Date.now()){
  if(!validBase(b)||!validCounter(now))return null;
  const allowed=gate(b,now),operationId=crypto.randomUUID();
  return db.prepare(`UPDATE orna_external_pdf_uploads SET operation_id=?,operation_until=?
    WHERE ${match} AND (operation_until IS NULL OR operation_until<=?) AND ${allowed.sql} AND ${missing}
    RETURNING *`).bind(operationId,now+300000,...matchArgs(b),now,...allowed.args,b.userId,b.recordKey).first();
}
export async function externalUploadCurrent(db,b,operationId,now=Date.now()){
  if(!validBase(b)||!uuid(operationId)||!validCounter(now))return false;
  const allowed=gate(b,now);
  return !!await db.prepare(`SELECT 1 AS allowed FROM orna_external_pdf_uploads WHERE ${match}
    AND operation_id=? AND operation_until>? AND ${allowed.sql} AND ${missing}`)
    .bind(...matchArgs(b),operationId,now,...allowed.args,b.userId,b.recordKey).first();
}
export async function releaseExternalUpload(db,b,operationId){
  if(!validBase(b)||!uuid(operationId))return;
  await db.prepare(`UPDATE orna_external_pdf_uploads SET operation_id=NULL,operation_until=NULL WHERE ${match} AND operation_id=?`)
    .bind(...matchArgs(b),operationId).run();
}
export async function resetExternalUploadSession(db,b,expectedVersion,operationId,now=Date.now()){
  if(!validBase(b)||!uuid(operationId)||!validCounter(expectedVersion)||!validCounter(now))return false;
  const allowed=gate(b,now);
  const result=await db.prepare(`UPDATE orna_external_pdf_uploads SET encrypted_session=NULL,acknowledged_bytes=0,
    checkpoint_version=checkpoint_version+1 WHERE ${match} AND checkpoint_version=? AND operation_id=? AND operation_until>?
    AND ${allowed.sql} AND ${missing}`).bind(...matchArgs(b),expectedVersion,operationId,now,...allowed.args,b.userId,b.recordKey).run();
  return result.meta.changes===1;
}

export async function externalUploadEligible(db,b,now=Date.now()){
  if(!validBase(b)||!validCounter(now))return false;
  const allowed=gate(b,now);
  return !!await db.prepare(`SELECT 1 AS allowed WHERE ${allowed.sql} AND ${missing}`).bind(...allowed.args,b.userId,b.recordKey).first();
}

// A response may be lost after the publication transaction deleted the
// checkpoint. Report success only for the exact owner/attempt and digest.
export async function externalUploadPublished(db,input,now=Date.now()){
  const b={...input,targetKey:'published'};
  if(!validBase(b)||!validCounter(now))return false;
  const allowed=gate(b,now);
  return !!await db.prepare(`SELECT 1 AS published FROM orna_external_pdf_locations WHERE user_id=? AND record_key=?
    AND provider=? AND connection_id=? AND upload_id=? AND size_bytes=? AND checksum=? AND filename=? AND ${allowed.sql}`)
    .bind(b.userId,b.recordKey,b.provider,b.connectionId,b.uploadId,b.size,b.checksum,b.filename,...allowed.args).first();
}

// Hash progress is independent of provider acknowledgement, and is committed
// before sending any newly hashed bytes. Only the current lease can advance it.
export async function checkpointSourceHash(db,b,step,operationId,now=Date.now()){
  if(!validBase(b)||!uuid(operationId)||!validCounter(now)||!validCounter(step?.expectedVersion)||!validCounter(step.offset)||
    step.offset>b.size||!envelope(step.encryptedState)||(step.offset===b.size?step.checksum!==b.checksum:step.checksum!==null))return false;
  const allowed=gate(b,now);
  const result=await db.prepare(`UPDATE orna_external_pdf_uploads SET source_hashed_bytes=?,source_hash_state=?,source_checksum=?,checkpoint_version=checkpoint_version+1
    WHERE ${match} AND checkpoint_version=? AND source_hashed_bytes<=? AND operation_id=? AND operation_until>?
    AND ${allowed.sql} AND ${missing}`).bind(step.offset,step.encryptedState,step.checksum,...matchArgs(b),step.expectedVersion,step.offset,operationId,now,...allowed.args,b.userId,b.recordKey).run();
  return result.meta.changes===1;
}

// Explicitly detach an abandoned attempt, not its user-owned remote object.
// No live pointer or valid lease can be removed. Safe after downgrade/revoke.
export async function abandonExternalUpload(db,user,key,upload,deviceScope,clientId,now=Date.now()){
  if(!validText(user,1024)||!id(key)||!uuid(upload)||typeof deviceScope!=='string'||!deviceScope.startsWith('device:')||!validCounter(now))return false;
  const result=await db.prepare(`DELETE FROM orna_external_pdf_uploads WHERE user_id=? AND record_key=? AND upload_id=?
    AND (operation_until IS NULL OR operation_until<=?) AND ${missing}
    AND EXISTS(SELECT 1 FROM orna_device_session d JOIN user u ON u.id=d.user_id WHERE d.id=? AND d.user_id=? AND d.client_id=? AND d.lease_expires_at>? AND u.emailVerified=1)
    AND (NOT EXISTS(SELECT 1 FROM orna_membership_cutover WHERE id=1) OR EXISTS(SELECT 1 FROM orna_memberships WHERE user_id=?))`)
    .bind(user,key,upload,now,user,key,deviceScope.slice(7),user,clientId,now,user).run();
  return result.meta.changes===1;
}
