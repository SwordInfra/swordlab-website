import {effectivePlanSql,plans} from './billing.mjs';
export const LEASE_TTL=180000;
export const leasesEnabled=env=>env?.ORNA_DEVICE_LEASES_ENABLED==='true';
export const leaseDenied=Object.freeze({error:'device_limit_reached'});
export const sessionRequired=Object.freeze({error:'device_session_required'});
export const leaseCapacity=(userId,now)=>({
  sql:`(SELECT COUNT(*) FROM orna_device_session WHERE user_id=? AND lease_expires_at>?)<
    (SELECT CASE (${effectivePlanSql}) WHEN 'pro' THEN ${plans.pro.limits.devices} WHEN 'plus' THEN ${plans.plus.limits.devices} ELSE ${plans.free.limits.devices} END)`,
  args:[userId,now,userId,now]
});
export function deviceDescription(agent=''){
  return {browser:/Edg\//i.test(agent)?'edge':/Chrome\//i.test(agent)?'chrome':'other',
    platform:/Windows/i.test(agent)?'windows':/Macintosh|Mac OS X/i.test(agent)?'mac':/Linux/i.test(agent)?'linux':'other'};
}
// Existing online sessions keep their leases after downgrade; no new slot
// can be acquired until usage is below the current plan limit.
export async function renewOnlineLease(db,userId,sessionId,now=Date.now(),description=null){
  const capacity=leaseCapacity(userId,now);
  const row=await db.prepare(`UPDATE orna_device_session SET lease_expires_at=?,last_active_at=?,browser=COALESCE(browser,?),platform=COALESCE(platform,?)
    WHERE id=? AND user_id=? AND EXISTS (SELECT 1 FROM user WHERE id=? AND emailVerified=1)
    AND (lease_expires_at>? OR (${capacity.sql})) RETURNING id`)
    .bind(now+LEASE_TTL,now,description?.browser??null,description?.platform??null,sessionId,userId,userId,now,...capacity.args).first();
  return Boolean(row);
}
export async function listOnlineSessions(db,userId,now=Date.now()){
  const [plan,rows]=await db.batch([
    db.prepare(`SELECT (${effectivePlanSql}) AS plan`).bind(userId,now),
    db.prepare(`SELECT id,browser,platform,created_at,last_active_at,lease_expires_at
      FROM orna_device_session WHERE user_id=? AND lease_expires_at>? ORDER BY last_active_at DESC,id`).bind(userId,now)
  ]);
  const effective=plan.results[0]?.plan??'free';
  const limit=plans[effective].limits.devices;
  return {limit,online:rows.results.length,over_limit:rows.results.length>limit,devices:rows.results};
}
export async function removeOnlineSession(db,userId,id){
  const row=await db.prepare('DELETE FROM orna_device_session WHERE user_id=? AND id=? RETURNING id').bind(userId,id).first();
  return Boolean(row);
}
