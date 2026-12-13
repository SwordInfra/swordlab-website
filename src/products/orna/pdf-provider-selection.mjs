import {storageOAuthConfig,storageKeyring} from './storage-oauth.mjs';
import {refreshStorageAccess} from './storage-token-lifecycle.mjs';

// This is an implementation registry, not a deploy-time feature flag.
// Register an external provider only when its complete I/O adapter ships.
export const pdfStorageProviders=Object.freeze([
  Object.freeze({provider:'orna_cloud',available:true}),
  Object.freeze({provider:'google_drive',available:false}),
  Object.freeze({provider:'dropbox',available:false})
]);
const validId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
const findActive=(db,user,provider)=>db.prepare("SELECT connection_id FROM orna_storage_connections WHERE user_id=? AND provider=? AND status='connected'").bind(user,provider).first();
export async function preparePdfProviderSelection(db,env,user,provider,plan,{registry=pdfStorageProviders,refresh=refreshStorageAccess,find=findActive}={}){
  if(!registry.some(p=>p.provider===provider&&p.available))throw Error('pdf_provider_unavailable');
  if(provider==='orna_cloud')return {};
  if(plan!=='pro')throw Error('pdf_storage_not_entitled');
  const ring=storageKeyring(env);
  try{storageOAuthConfig(env,provider);}catch{throw Error('pdf_provider_unavailable');}
  if(!ring)throw Error('pdf_provider_unavailable');
  const row=await find(db,user,provider);
  if(!validId(row?.connection_id))throw Error('pdf_provider_authorization_required');
  let access;
  try{access=await refresh(db,env,ring,user,row.connection_id);}
  catch(e){
    if(['storage_authorization_required','storage_connection_invalid'].includes(e.message))throw Error('pdf_provider_authorization_required');
    if(['storage_connection_busy','storage_connection_changed'].includes(e.message))throw Error('pdf_provider_busy');
    throw Error('pdf_provider_unavailable');
  }
  if(access.provider!==provider||!Number.isSafeInteger(access.version)||access.version<1)throw Error('pdf_provider_unavailable');
  return {provider,connectionId:row.connection_id,version:access.version};
}

// Compose into the settings CAS, not a separate post-check. A revocation,
// reconnect or concurrent provider operation invalidates the proof.
export function providerSelectionFence(user,provider,proof,now){
  if(!provider||provider==='orna_cloud')return {sql:'1',args:[]};
  if(proof?.provider!==provider||!validId(proof.connectionId)||!Number.isSafeInteger(proof.version)||proof.version<1)return {sql:'0',args:[]};
  return {sql:"EXISTS (SELECT 1 FROM orna_storage_connections WHERE user_id=? AND provider=? AND connection_id=? AND version=? AND status='connected' AND (operation_until IS NULL OR operation_until<=?))",
    args:[user,provider,proof.connectionId,proof.version,now]};
}
