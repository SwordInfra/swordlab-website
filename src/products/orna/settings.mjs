import {pdfStorageProviders,providerSelectionFence} from './pdf-provider-selection.mjs';
import {cloudAccessCondition} from './cloud-retention.mjs';
import {effectivePlanSql,resolveEntitlements} from './billing.mjs';
// Reading sync is independent of the PDF byte storage provider. Keep the
// existing internal mode values for library/progress consent and CAS.
export const providers=Object.freeze([
  {mode:'off',available:true},
  {mode:'orna_cloud',available:true}
]);
export const supportedMode=mode=>providers.some(p=>p.mode===mode&&p.available);
const knownPdfProvider=provider=>pdfStorageProviders.some(p=>p.provider===provider);
const allowedKeys=new Set(['sync_mode','sync_local_pdfs','store_online_pdfs','online_pdf_preference','expected_updated_at','confirm_disable','pdf_storage_provider']);
export const modeStatement=(db,userId,now=Date.now())=>{
  const gate=cloudAccessCondition(userId,now);
  return db.prepare(`SELECT CASE WHEN ${gate.sql} THEN sync_mode ELSE 'off' END AS sync_mode,updated_at FROM orna_settings WHERE user_id=?`).bind(...gate.args,userId);
};
export function validSettings(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!allowedKeys.has(key))||!supportedMode(input.sync_mode))return false;
  const explicitProvider=Object.hasOwn(input,'pdf_storage_provider');
  if(explicitProvider&&(!knownPdfProvider(input.pdf_storage_provider)||input.sync_mode!=='orna_cloud'||!Object.hasOwn(input,'expected_updated_at')))return false;
  if(Object.hasOwn(input,'online_pdf_preference')&&!['source','cloud'].includes(input.online_pdf_preference))return false;
  const keys=Object.keys(input).filter(key=>!['online_pdf_preference','pdf_storage_provider'].includes(key));
  const flags=typeof input.sync_local_pdfs==='boolean'&&typeof input.store_online_pdfs==='boolean';
  if((Object.hasOwn(input,'online_pdf_preference')||explicitProvider)&&!flags)return false;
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
  if(input.sync_mode==='off')return input.confirm_disable===true;
  return !Object.hasOwn(input,'confirm_disable')&&typeof input.sync_local_pdfs==='boolean'&&typeof input.store_online_pdfs==='boolean';
}
export const settingsStatement=(db,userId)=>db.prepare('SELECT sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference,pdf_storage_provider FROM orna_settings WHERE user_id=?').bind(userId);
export const settingsResponse=(userId,row)=>({user_id:userId,sync_mode:row?.sync_mode||'off',sync_local_pdfs:row?.sync_local_pdfs===1,store_online_pdfs:row?.store_online_pdfs===1,online_pdf_preference:row?.online_pdf_preference||'source',updated_at:row?.updated_at??null,providers,pdf_storage_provider:row?.pdf_storage_provider||'orna_cloud',pdf_storage_providers:pdfStorageProviders});
// The web console needs preferences and current grants from one snapshot.
// Mutations retain their own authorization and version checks.
export async function getConsoleSettings(db,userId,now=Date.now()){
  const [row,subscription,trial,grant]=(await db.batch([
    settingsStatement(db,userId),
    ...['orna_subscriptions','orna_trials','orna_admin_grants'].map(table=>
      db.prepare('SELECT * FROM '+table+' WHERE user_id=?').bind(userId))
  ])).map(result=>result.results[0]??null);
  const billing=resolveEntitlements(subscription,trial,now,grant);
  return {settings:settingsResponse(userId,row),billing};
}
export async function getSettings(db,userId){return settingsResponse(userId,await settingsStatement(db,userId).first());}
// Compose a mode-only change without overwriting any PDF preferences.
export function enableSyncStatement(db,userId,now,gate){
  return db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at) SELECT ?,?,? WHERE ${gate.sql}
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at)
      WHERE orna_settings.sync_mode<>excluded.sync_mode`).bind(userId,'orna_cloud',now,...gate.args);
}
export async function setSettings(db,userId,input,now=Date.now(),proof=null){
  if(!validSettings(input))throw Error('Unsupported settings');
  const {sync_mode:mode,sync_local_pdfs:local,store_online_pdfs:online,online_pdf_preference:preference,pdf_storage_provider:pdfProvider}=input;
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
    return saved.meta.changes===1?settingsResponse(userId,row.results[0]):null;
  }

  if(pdfProvider&&!pdfStorageProviders.some(p=>p.provider===pdfProvider&&p.available))throw Error('pdf_provider_unavailable');
  const fence=providerSelectionFence(userId,pdfProvider,proof,now);
  const proRequired=local===true||!!pdfProvider&&pdfProvider!=='orna_cloud';
  const gate=cloudAccessCondition(userId,now);
  const enableSql=gate.sql+(proRequired?` AND (${effectivePlanSql})='pro'`:'')+' AND '+fence.sql;
  const enableArgs=[...gate.args,...(proRequired?[userId,now]:[]),...fence.args];
  const canEnable=()=>db.prepare('SELECT ('+enableSql+') AS allowed').bind(...enableArgs).first();
  if(!(await canEnable()).allowed)return null;

  // The current web UI uses optimistic concurrency for every settings write.
  // An old tab must not turn sync back on after a confirmed disable.
  if(Object.hasOwn(input,'expected_updated_at')){
    const version=input.expected_updated_at;
    const write=db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference,pdf_storage_provider)
      SELECT ?,?,?,?,?,COALESCE(?,'source'),COALESCE(?,'orna_cloud') WHERE
      ((? IS NULL AND NOT EXISTS (SELECT 1 FROM orna_settings WHERE user_id=?))
      OR EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND updated_at=?)) AND ${enableSql}
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,
        updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at),
        sync_local_pdfs=excluded.sync_local_pdfs,store_online_pdfs=excluded.store_online_pdfs,online_pdf_preference=COALESCE(?,orna_settings.online_pdf_preference),
        pdf_storage_provider=COALESCE(?,orna_settings.pdf_storage_provider)
      WHERE orna_settings.updated_at=?`).bind(userId,mode,now,Number(local),Number(online),preference??null,pdfProvider??null,version,userId,userId,version,...enableArgs,preference??null,pdfProvider??null,version);
    const [saved,row]=await db.batch([write,settingsStatement(db,userId)]);
    return saved.meta.changes===1?settingsResponse(userId,row.results[0]):null;
  }

  if(local===undefined){
    // Legacy mode-only requests must not overwrite the user's PDF preferences.
    await enableSyncStatement(db,userId,now,{sql:enableSql,args:enableArgs}).run();
  }else{
    await db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference) SELECT ?,?,?,?,?,COALESCE(?,'source') WHERE ${enableSql}
      ON CONFLICT(user_id) DO UPDATE SET sync_mode=excluded.sync_mode,updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at),
        sync_local_pdfs=excluded.sync_local_pdfs,store_online_pdfs=excluded.store_online_pdfs,online_pdf_preference=COALESCE(?,orna_settings.online_pdf_preference)
      WHERE orna_settings.sync_mode<>excluded.sync_mode OR orna_settings.sync_local_pdfs<>excluded.sync_local_pdfs
        OR orna_settings.store_online_pdfs<>excluded.store_online_pdfs OR (? IS NOT NULL AND orna_settings.online_pdf_preference<>?)`).bind(userId,mode,now,Number(local),Number(online),preference??null,...enableArgs,preference??null,preference??null,preference??null).run();
  }
  if(!(await canEnable()).allowed)return null;
  return getSettings(db,userId);
}
