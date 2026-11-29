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
export async function getSettings(db,userId){
  const row=await modeStatement(db,userId).first();
  return {user_id:userId,sync_mode:row?.sync_mode||'off',updated_at:row?.updated_at??null,providers};
}
export async function setSettings(db,userId,mode,now=Date.now()){
  if(!supportedMode(mode))throw Error('Unsupported sync mode');
  await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=excluded.updated_at
    WHERE orna_settings.sync_mode<>excluded.sync_mode`).bind(userId,mode,now).run();
  return getSettings(db,userId);
}
