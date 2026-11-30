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
  const keys=Object.keys(input);
  return keys.length===1||(keys.length===3&&typeof input.sync_local_pdfs==='boolean'&&typeof input.store_online_pdfs==='boolean');
}
export async function getSettings(db,userId){
  const row=await db.prepare('SELECT sync_mode,updated_at,sync_local_pdfs,store_online_pdfs FROM orna_settings WHERE user_id=?').bind(userId).first();
  return {user_id:userId,sync_mode:row?.sync_mode||'off',sync_local_pdfs:row?.sync_local_pdfs===1,store_online_pdfs:row?.store_online_pdfs===1,updated_at:row?.updated_at??null,providers};
}
export async function setSettings(db,userId,input,now=Date.now()){
  if(!validSettings(input))throw Error('Unsupported settings');
  const {sync_mode:mode,sync_local_pdfs:local,store_online_pdfs:online}=input;
  if(local===undefined){
    // Legacy mode-only requests must not overwrite the user's PDF preferences.
    await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES (?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=excluded.updated_at
      WHERE orna_settings.sync_mode<>excluded.sync_mode`).bind(userId,mode,now).run();
  }else{
    await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs) VALUES (?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=excluded.updated_at,
        sync_local_pdfs=excluded.sync_local_pdfs,store_online_pdfs=excluded.store_online_pdfs
      WHERE orna_settings.sync_mode<>excluded.sync_mode OR orna_settings.sync_local_pdfs<>excluded.sync_local_pdfs
        OR orna_settings.store_online_pdfs<>excluded.store_online_pdfs`).bind(userId,mode,now,Number(local),Number(online)).run();
  }
  return getSettings(db,userId);
}
