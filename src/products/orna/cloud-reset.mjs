import {cloudAccessCondition} from './cloud-retention.mjs';

export const resetHeader='X-Orna-Reset-Version';
export const validResetVersion=value=>Number.isSafeInteger(value)&&value>=0;
export function parseResetVersion(raw){
  if(raw===null)return 0;
  if(typeof raw!=='string'||!/^(0|[1-9][0-9]{0,15})$/.test(raw))return null;
  const value=Number(raw);
  return validResetVersion(value)?value:null;
}
const legacy=()=>({version:0,deviceId:null});

// An old request must carry its original reset version into the transaction.
export function resetCondition(userId,context=legacy()){
  if(!context||!validResetVersion(context.version))return {sql:'0',args:[]};
  if(context.version===0)return {
    sql:'NOT EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=?)',args:[userId]
  };
  if(typeof context.deviceId!=='string'||!context.deviceId)return {sql:'0',args:[]};
  return {sql:`EXISTS(SELECT 1 FROM orna_cloud_reset r JOIN orna_device_session d
    ON d.user_id=r.user_id AND d.cloud_reset_version=r.reset_version
    JOIN user u ON u.id=r.user_id AND u.emailVerified=1
    WHERE r.user_id=? AND r.reset_version=? AND r.clearing=0 AND d.id=?)`,
    args:[userId,context.version,context.deviceId]};
}
export function syncCondition(userId,now,commercial,context=legacy()){
  const entitlement=cloudAccessCondition(userId,now,commercial);
  const reset=resetCondition(userId,context);
  return {sql:`(${entitlement.sql}) AND (${reset.sql})`,args:[...entitlement.args,...reset.args]};
}
export function settingsResetCondition(userId,versioned,context=null){
  if(context!==null)return resetCondition(userId,context);
  return {sql:versioned?
    'NOT EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=? AND clearing=1)':
    'NOT EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=?)',args:[userId]};
}
export async function getResetState(db,userId,deviceId=null){
  const row=await db.prepare(`SELECT r.reset_version,r.clearing,
    EXISTS(SELECT 1 FROM orna_device_session d WHERE d.id=? AND d.user_id=r.user_id AND d.cloud_reset_version=r.reset_version) AS consented
    FROM orna_cloud_reset r WHERE r.user_id=?`).bind(deviceId,userId).first();
  return row?{reset_version:row.reset_version,clearing:!!row.clearing,device_consent_required:!row.consented}:
    {reset_version:0,clearing:false,device_consent_required:false};
}
export function validResetConsent(input){
  return input&&Object.keys(input).length===2&&Object.hasOwn(input,'reset_version')&&
    input.confirm===true&&validResetVersion(input.reset_version)&&input.reset_version>0;
}
export async function grantResetConsent(db,userId,deviceId,version,now=Date.now(),commercial=false){
  if(!deviceId||!validResetVersion(version)||version===0)return false;
  const gate=cloudAccessCondition(userId,now,commercial);
  const row=await db.prepare(`UPDATE orna_device_session SET cloud_reset_version=?
    WHERE id=? AND user_id=? AND lease_expires_at>?
    AND EXISTS(SELECT 1 FROM user WHERE id=? AND emailVerified=1)
    AND EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=? AND reset_version=? AND clearing=0)
    AND EXISTS(SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud')
    AND (${gate.sql}) RETURNING id`).bind(version,deviceId,userId,now,userId,userId,version,userId,...gate.args).first();
  return !!row;
}

export async function resetAllowed(db,userId,context){
  const gate=resetCondition(userId,context);
  return !!(await db.prepare('SELECT ('+gate.sql+') AS allowed').bind(...gate.args).first()).allowed;
}
