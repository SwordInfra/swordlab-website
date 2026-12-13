import {effectivePlanSql} from './billing.mjs';

export function readerEntitledUntil(billing,now=Date.now()){
  if(!['plus','pro'].includes(billing?.effective_plan))return null;
  const expires=[billing.subscription?.active?billing.subscription.period_end_at:null,
    billing.trial?.status==='active'?billing.trial.ends_at:null,
    billing.admin_grant?.active?billing.admin_grant.ends_at:null]
    .filter(value=>Number.isSafeInteger(value)&&value>now);
  return expires.length?Math.max(...expires):null;
}
export const validReaderPreference=input=>Object.keys(input).length===2&&typeof input.reader_enabled==='boolean'&&
  Object.hasOwn(input,'expected_reader_updated_at')&&(input.expected_reader_updated_at===null||
    Number.isSafeInteger(input.expected_reader_updated_at)&&input.expected_reader_updated_at>=0);
export async function getReaderPreference(db,userId){
  const row=await db.prepare('SELECT enabled,updated_at FROM orna_reader_preferences WHERE user_id=?').bind(userId).first();
  return {reader_enabled:row?.enabled===1,reader_preference_updated_at:row?.updated_at??null};
}
export async function setReaderPreference(db,userId,input,now=Date.now()){
  if(!validReaderPreference(input))throw Error('invalid_reader_preference');
  const version=input.expected_reader_updated_at;
  const saved=await db.prepare(`INSERT INTO orna_reader_preferences(user_id,enabled,updated_at)
    SELECT ?,?,? WHERE (${effectivePlanSql}) IN ('plus','pro')
    AND ((? IS NULL AND NOT EXISTS (SELECT 1 FROM orna_reader_preferences WHERE user_id=?))
       OR EXISTS (SELECT 1 FROM orna_reader_preferences WHERE user_id=? AND updated_at=?))
    ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,updated_at=MAX(orna_reader_preferences.updated_at+1,excluded.updated_at)
    WHERE orna_reader_preferences.updated_at=?`).bind(userId,Number(input.reader_enabled),now,userId,now,version,userId,userId,version,version).run();
  return saved.meta.changes===1;
}
