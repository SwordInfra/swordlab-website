// Reuse the existing bounded counter table without retaining account admission.
const HOUR=3600000;
export const normalizeWaitlistEmail=value=>typeof value==='string'?value.trim().toLowerCase():'';
export const validWaitlistEmail=email=>email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
export async function allowWaitlistRequest(db,key,now=Date.now()){
  const start=Math.floor(now/HOUR)*HOUR;
  const row=await db.prepare(`INSERT INTO account_waitlist_rate(key,window_start,count) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET window_start=excluded.window_start,
    count=CASE WHEN account_waitlist_rate.window_start=excluded.window_start THEN count+1 ELSE 1 END
    WHERE account_waitlist_rate.window_start<>excluded.window_start OR count<10 RETURNING count`).bind(key,start).first();
  return !!row;
}
export async function pruneWaitlistRate(db,now=Date.now()){
  await db.prepare('DELETE FROM account_waitlist_rate WHERE window_start<?').bind(now-24*HOUR).run();
}
