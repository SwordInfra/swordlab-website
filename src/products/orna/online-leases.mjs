import {effectivePlanSql,plans} from './billing.mjs';
export const LEASE_TTL=180000;
export const leaseDenied=Object.freeze({error:'device_limit_reached'});
export const sessionRequired=Object.freeze({error:'device_session_required'});
export const leaseCapacity=(userId,now)=>({
  sql:`(SELECT COUNT(*) FROM orna_device_session WHERE user_id=? AND lease_expires_at>?)<
    (SELECT CASE (${effectivePlanSql}) WHEN 'pro' THEN ${plans.pro.limits.devices} WHEN 'plus' THEN ${plans.plus.limits.devices} ELSE ${plans.free.limits.devices} END)`,
  args:[userId,now,userId,now]
});
// Trust only Cloudflare's client address, never an extension-supplied body or X-Forwarded-For.
export function validClientIp(value){
  if(typeof value!=='string'||value.length>45)return null;
  if(/^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(value)&&value.split('.').every(part=>Number(part)<=255))return value;
  if(!value.includes(':')||!/^[0-9a-f:.]+$/i.test(value))return null;
  try{return new URL('http://['+value+']/').hostname.slice(1,-1);}catch{return null;}
}
export function deviceDescription(agent='',ip=null){
  return {browser:/Edg\//i.test(agent)?'edge':/Chrome\//i.test(agent)?'chrome':'other',
    ip:validClientIp(ip),platform:/Windows/i.test(agent)?'windows':/Macintosh|Mac OS X/i.test(agent)?'mac':/Linux/i.test(agent)?'linux':'other'};
}
// Existing online sessions keep their leases after downgrade; no new slot
// can be acquired until usage is below the current plan limit.
export async function renewOnlineLease(db,userId,sessionId,now=Date.now(),description=null){
  const capacity=leaseCapacity(userId,now);
  const row=await db.prepare(`UPDATE orna_device_session SET lease_expires_at=?,last_active_at=?,browser=COALESCE(browser,?),platform=COALESCE(platform,?),last_ip=COALESCE(?,last_ip)
    WHERE id=? AND user_id=? AND EXISTS (SELECT 1 FROM user WHERE id=? AND emailVerified=1)
    AND (lease_expires_at>? OR (${capacity.sql})) RETURNING id`)
    .bind(now+LEASE_TTL,now,description?.browser??null,description?.platform??null,description?.ip??null,sessionId,userId,userId,now,...capacity.args).first();
  return Boolean(row);
}
export async function listOnlineSessions(db,userId,now=Date.now()){
  return onlineView(await db.batch(onlineStatements(db,userId,now)));
}
export function onlineStatements(db,userId,now){
  return [
    db.prepare(`SELECT (${effectivePlanSql}) AS plan`).bind(userId,now),
    db.prepare(`SELECT id,browser,platform,last_ip AS ip,created_at,last_active_at,lease_expires_at
      FROM orna_device_session WHERE user_id=? AND lease_expires_at>? ORDER BY last_active_at DESC,id`).bind(userId,now)
  ];
}
export function onlineView([plan,rows]){
  const effective=plan.results[0]?.plan??'free';
  const limit=plans[effective].limits.devices;
  return {plan:effective,limit,online:rows.results.length,over_limit:rows.results.length>limit,devices:rows.results};
}
export async function removeOnlineSession(db,userId,id){
  const row=await db.prepare('DELETE FROM orna_device_session WHERE user_id=? AND id=? RETURNING id').bind(userId,id).first();
  return Boolean(row);
}
