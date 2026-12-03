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
export const modeStatement=(db,userId)=>db.prepare('SELECT sync_mode,updated_at FROM orna_settings WHERE user_id=?').bind(userId);
export function validSettings(input){
  if(!supportedMode(input.sync_mode))return false;
  if(Object.hasOwn(input,'online_pdf_preference')&&!['source','cloud'].includes(input.online_pdf_preference))return false;
  const keys=Object.keys(input).filter(key=>key!=='online_pdf_preference');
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
  const allowed=['sync_mode','sync_local_pdfs','store_online_pdfs','online_pdf_preference','expected_updated_at','confirm_disable'];
  if(Object.keys(input).some(key=>!allowed.includes(key)))return false;
  if(input.sync_mode==='off')return input.confirm_disable===true;
  return !Object.hasOwn(input,'confirm_disable')&&typeof input.sync_local_pdfs==='boolean'&&typeof input.store_online_pdfs==='boolean';
}
const settingsStatement=(db,userId)=>db.prepare('SELECT sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference,sync_generation FROM orna_settings WHERE user_id=?').bind(userId);
const response=(userId,row)=>({user_id:userId,sync_mode:row?.sync_mode||'off',sync_local_pdfs:row?.sync_local_pdfs===1,store_online_pdfs:row?.store_online_pdfs===1,online_pdf_preference:row?.online_pdf_preference||'source',updated_at:row?.updated_at??null,sync_generation:row?.sync_generation??0,providers});
export async function getSettings(db,userId){return response(userId,await settingsStatement(db,userId).first());}
export async function setSettings(db,userId,input,now=Date.now()){
  if(!validSettings(input))throw Error('Unsupported settings');
  const {sync_mode:mode,sync_local_pdfs:local,store_online_pdfs:online,online_pdf_preference:preference}=input;
  // A destructive transition requires explicit confirmation of the observed
  // settings version. All deletes and the mode change commit together in D1.
  if(mode==='off'){
    if(input.confirm_disable!==true)return null;
    const version=input.expected_updated_at;
    const active="EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud' AND updated_at=?)";
    const deletes=['orna_progress','orna_library','orna_library_state'].map(table=>
      db.prepare('DELETE FROM '+table+' WHERE user_id=? AND '+active).bind(userId,userId,version));
    const update=db.prepare(`UPDATE orna_settings SET sync_mode='off',updated_at=MAX(updated_at+1,?),sync_generation=sync_generation+1,
      sync_local_pdfs=COALESCE(?,sync_local_pdfs),store_online_pdfs=COALESCE(?,store_online_pdfs),online_pdf_preference=COALESCE(?,online_pdf_preference)
      WHERE user_id=? AND sync_mode='orna_cloud' AND updated_at=?`)
      .bind(now,local===undefined?null:Number(local),online===undefined?null:Number(online),preference??null,userId,version);
    const results=await db.batch([...deletes,update,settingsStatement(db,userId)]);
    return results[3].meta.changes===1?response(userId,results[4].results[0]):null;
  }

  // The current web UI uses optimistic concurrency for every settings write.
  // An old tab must not turn sync back on after a confirmed disable.
  if(Object.hasOwn(input,'expected_updated_at')){
    const version=input.expected_updated_at;
    const write=db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference)
      SELECT ?,?,?,?,?,COALESCE(?,'source') WHERE
      (? IS NULL AND NOT EXISTS (SELECT 1 FROM orna_settings WHERE user_id=?))
      OR EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND updated_at=?)
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,
        updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at),
        sync_local_pdfs=excluded.sync_local_pdfs,store_online_pdfs=excluded.store_online_pdfs,online_pdf_preference=COALESCE(?,orna_settings.online_pdf_preference)
      WHERE orna_settings.updated_at=?`).bind(userId,mode,now,Number(local),Number(online),preference??null,version,userId,userId,version,preference??null,version);
    const [saved,row]=await db.batch([write,settingsStatement(db,userId)]);
    return saved.meta.changes===1?response(userId,row.results[0]):null;
  }

  if(local===undefined){
    // Legacy mode-only requests must not overwrite the user's PDF preferences.
    await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES (?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at)
      WHERE orna_settings.sync_mode<>excluded.sync_mode`).bind(userId,mode,now).run();
  }else{
    await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference) VALUES (?,?,?,?,?,COALESCE(?,'source'))
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at),
        sync_local_pdfs=excluded.sync_local_pdfs,store_online_pdfs=excluded.store_online_pdfs,online_pdf_preference=COALESCE(?,orna_settings.online_pdf_preference)
      WHERE orna_settings.sync_mode<>excluded.sync_mode OR orna_settings.sync_local_pdfs<>excluded.sync_local_pdfs
        OR orna_settings.store_online_pdfs<>excluded.store_online_pdfs OR (? IS NOT NULL AND orna_settings.online_pdf_preference<>?)`).bind(userId,mode,now,Number(local),Number(online),preference??null,preference??null,preference??null,preference??null).run();
  }
  return getSettings(db,userId);
}
