import {cloudAccess,cloudAccessCondition} from './cloud-retention.mjs';
import {effectivePlanSql} from './billing.mjs';
import {startFreshCloudDataset} from './cloud-dataset.mjs';
// Orna product settings only. The user ID identifies the owner, not a shared account preference.
// Only implemented providers may be persisted. Future providers need a
// migration and authorization flow before becoming selectable.
export const providers=Object.freeze([
  {mode:'off',available:true},
  {mode:'orna_cloud',available:true},
  {mode:'google_drive',available:false},
  {mode:'evernote',available:false}
]);
export const supportedMode=mode=>providers.some(p=>p.mode===mode&&p.available);
export const modeStatement=(db,userId,now=Date.now(),commercial=false,epoch)=>{
  const gate=cloudAccessCondition(userId,now,commercial,epoch);
  return db.prepare(`SELECT CASE WHEN ${gate.sql} THEN sync_mode ELSE 'off' END AS sync_mode,updated_at FROM orna_settings WHERE user_id=?`).bind(...gate.args,userId);
};
export function validSettings(input){
  if(!supportedMode(input.sync_mode))return false;
  if(Object.hasOwn(input,'online_pdf_preference')&&!['source','cloud'].includes(input.online_pdf_preference))return false;
  if(Object.hasOwn(input,'confirm_fresh_library')&&(input.confirm_fresh_library!==true||input.sync_mode!=='orna_cloud'||!Object.hasOwn(input,'expected_updated_at')||typeof input.sync_local_pdfs!=='boolean'||typeof input.store_online_pdfs!=='boolean'))return false;
  const keys=Object.keys(input).filter(key=>key!=='online_pdf_preference'&&key!=='confirm_fresh_library');
  const flags=typeof input.sync_local_pdfs==='boolean'&&typeof input.store_online_pdfs==='boolean';
  if(Object.hasOwn(input,'online_pdf_preference')&&!flags)return false;
  if(input.confirm_disable===true&&input.sync_mode==='off'&&Number.isSafeInteger(input.expected_updated_at)&&input.expected_updated_at>=0){
    return keys.length===3||(keys.length===5&&flags);
  }
  if(input.sync_mode==='orna_cloud'&&keys.length===4&&flags&&Object.hasOwn(input,'expected_updated_at')){
    return input.expected_updated_at===null||Number.isSafeInteger(input.expected_updated_at)&&input.expected_updated_at>=0;
  }
  return keys.length===1||(keys.length===3&&flags);
}
// Versioned writes are required for clients outside the web console. Never
// accept an owner identifier or a legacy blind update from these clients.
export function validVersionedSettings(input){
  if(!validSettings(input)||!Object.hasOwn(input,'expected_updated_at'))return false;
  const allowed=['sync_mode','sync_local_pdfs','store_online_pdfs','online_pdf_preference','expected_updated_at','confirm_disable','confirm_fresh_library'];
  if(Object.keys(input).some(key=>!allowed.includes(key)))return false;
  if(input.sync_mode==='off')return input.confirm_disable===true;
  return !Object.hasOwn(input,'confirm_disable')&&typeof input.sync_local_pdfs==='boolean'&&typeof input.store_online_pdfs==='boolean';
}
const settingsStatement=(db,userId)=>db.prepare('SELECT sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference FROM orna_settings WHERE user_id=?').bind(userId);
const response=(userId,row)=>({user_id:userId,sync_mode:row?.sync_mode||'off',sync_local_pdfs:row?.sync_local_pdfs===1,store_online_pdfs:row?.store_online_pdfs===1,online_pdf_preference:row?.online_pdf_preference||'source',updated_at:row?.updated_at??null,providers});
export async function getSettings(db,userId){return response(userId,await settingsStatement(db,userId).first());}
export async function setSettings(db,userId,input,now=Date.now(),commercial=false){
  if(!validSettings(input))throw Error('Unsupported settings');
  const {sync_mode:mode,sync_local_pdfs:local,store_online_pdfs:online,online_pdf_preference:preference}=input;
  // Pausing synchronization retains all account data. Keep the existing
  // confirmation and settings CAS so a stale tab cannot change the mode.
  if(mode==='off'){
    if(input.confirm_disable!==true)return null;
    const version=input.expected_updated_at;
    const update=db.prepare(`UPDATE orna_settings SET sync_mode='off',updated_at=MAX(updated_at+1,?),
      sync_local_pdfs=COALESCE(?,sync_local_pdfs),store_online_pdfs=COALESCE(?,store_online_pdfs),online_pdf_preference=COALESCE(?,online_pdf_preference)
      WHERE user_id=? AND sync_mode='orna_cloud' AND updated_at=?`)
      .bind(now,local===undefined?null:Number(local),online===undefined?null:Number(online),preference??null,userId,version);
    const [saved,row]=await db.batch([update,settingsStatement(db,userId)]);
    return saved.meta.changes===1?response(userId,row.results[0]):null;
  }

  if(commercial&&(await cloudAccess(db,userId,now)).state==='expired'){
    return await startFreshCloudDataset(db,userId,input,now)?getSettings(db,userId):null;
  }
  const gate=cloudAccessCondition(userId,now,commercial);
  const enableSql=gate.sql+(commercial&&local===true?` AND (${effectivePlanSql})='pro'`:'');
  const enableArgs=[...gate.args,...(commercial&&local===true?[userId,now]:[])];
  const canEnable=()=>db.prepare('SELECT ('+enableSql+') AS allowed').bind(...enableArgs).first();
  if(commercial&&!(await canEnable()).allowed)return null;

  // The current web UI uses optimistic concurrency for every settings write.
  // An old tab must not turn sync back on after a confirmed disable.
  if(Object.hasOwn(input,'expected_updated_at')){
    const version=input.expected_updated_at;
    const write=db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference)
      SELECT ?,?,?,?,?,COALESCE(?,'source') WHERE
      ((? IS NULL AND NOT EXISTS (SELECT 1 FROM orna_settings WHERE user_id=?))
      OR EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND updated_at=?)) AND ${enableSql}
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,
        updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at),
        sync_local_pdfs=excluded.sync_local_pdfs,store_online_pdfs=excluded.store_online_pdfs,online_pdf_preference=COALESCE(?,orna_settings.online_pdf_preference)
      WHERE orna_settings.updated_at=?`).bind(userId,mode,now,Number(local),Number(online),preference??null,version,userId,userId,version,...enableArgs,preference??null,version);
    const [saved,row]=await db.batch([write,settingsStatement(db,userId)]);
    return saved.meta.changes===1?response(userId,row.results[0]):null;
  }

  if(local===undefined){
    // Legacy mode-only requests must not overwrite the user's PDF preferences.
    await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at) SELECT ?,?,? WHERE ${enableSql}
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at)
      WHERE orna_settings.sync_mode<>excluded.sync_mode`).bind(userId,mode,now,...enableArgs).run();
  }else{
    await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference) SELECT ?,?,?,?,?,COALESCE(?,'source') WHERE ${enableSql}
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at),
        sync_local_pdfs=excluded.sync_local_pdfs,store_online_pdfs=excluded.store_online_pdfs,online_pdf_preference=COALESCE(?,orna_settings.online_pdf_preference)
      WHERE orna_settings.sync_mode<>excluded.sync_mode OR orna_settings.sync_local_pdfs<>excluded.sync_local_pdfs
        OR orna_settings.store_online_pdfs<>excluded.store_online_pdfs OR (? IS NOT NULL AND orna_settings.online_pdf_preference<>?)`).bind(userId,mode,now,Number(local),Number(online),preference??null,...enableArgs,preference??null,preference??null,preference??null).run();
  }
  if(commercial&&!(await canEnable()).allowed)return null;
  return getSettings(db,userId);
}
