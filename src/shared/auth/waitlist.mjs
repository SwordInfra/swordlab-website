import {digest,randomToken} from './extension.mjs';
import {sendAccountEmail} from './email.mjs';

const HOUR=3600000, WEEK=7*24*HOUR, LEASE=5*60000;
export const waitlistEnabled=env=>env.ACCOUNT_REGISTRATION_MODE==='waitlist';
export const normalizeWaitlistEmail=value=>typeof value==='string'?value.trim().toLowerCase():'';
export const validWaitlistEmail=email=>email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
const validId=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
const unused='NOT EXISTS(SELECT 1 FROM user WHERE lower(user.email)=account_waitlist.email)';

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
export async function joinWaitlist(db,input,now=Date.now()){
  const email=normalizeWaitlistEmail(input);
  if(!validWaitlistEmail(email))throw Error('invalid_waitlist');
  // Duplicate applications and existing accounts get the same public response.
  await db.prepare(`INSERT INTO account_waitlist(id,email,requested_at)
    SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM user WHERE lower(email)=?)
    ON CONFLICT(email) DO NOTHING`).bind(crypto.randomUUID(),email,now,email).run();
  return {ok:true};
}
export async function addAndInviteWaitlist(env,input,actor){
  const email=normalizeWaitlistEmail(input);
  await joinWaitlist(env.AUTH_DB,email);
  const row=await env.AUTH_DB.prepare('SELECT id FROM account_waitlist WHERE email=? AND NOT EXISTS(SELECT 1 FROM user WHERE lower(user.email)=account_waitlist.email)').bind(email).first();
  if(!row)return {status:'unavailable'};
  return inviteWaitlist(env,row.id,actor);
}
const statusSQL=`CASE WHEN EXISTS(SELECT 1 FROM user WHERE lower(user.email)=w.email) THEN 'registered'
 WHEN w.revoked_at IS NOT NULL THEN 'revoked'
 WHEN w.approved_at IS NULL THEN 'pending'
 WHEN w.expires_at<=? THEN 'expired'
 WHEN w.delivery='failed' THEN 'delivery_failed'
 WHEN w.delivery='sending' THEN 'sending'
 ELSE 'invited' END`;
export async function listWaitlist(db,{limit=50,page=1,search='',status='all'}={},now=Date.now()){
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(page)||page<1||page>1000000||typeof search!=='string'||search.length>254||!['all','pending','invited','registered','expired','revoked','delivery_failed','sending'].includes(status))throw Error('invalid_waitlist');
  const base=`SELECT w.id,w.email,w.requested_at,w.approved_at,w.expires_at,w.delivery,w.revoked_at,${statusSQL} AS status FROM account_waitlist w`;
  const filter="WHERE (?='' OR instr(email,?)>0) AND (?='all' OR status=?)";
  const q=search.trim().toLowerCase(),params=[now,q,q,status,status];
  const [count,rows]=await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM (${base}) ${filter}`).bind(...params),
    db.prepare(`SELECT * FROM (${base}) ${filter} ORDER BY requested_at DESC,id DESC LIMIT ? OFFSET ?`).bind(...params,limit,(page-1)*limit)
  ]);
  return {entries:rows.results,total:count.results[0].total,page,limit};
}
export async function inviteWaitlist(env,id,actor,{resend=false,now=Date.now()}={}){
  if(!validId(id)||typeof actor!=='string'||!actor||actor.length>256)throw Error('invalid_waitlist');
  if(!env.EMAIL?.send)throw Error('email_unavailable');
  const token=randomToken(),hash=await digest(token);
  // Persist the digest before delivery. A failed or ambiguous provider result
  // is retryable; a resend rotates the prior token. Concurrent sends are leased.
  const row=await env.AUTH_DB.prepare(`UPDATE account_waitlist SET
    approved_at=COALESCE(approved_at,?),approved_by=COALESCE(approved_by,?),
    token_hash=?,expires_at=?,delivery='sending',send_started_at=?,revoked_at=NULL,revoked_by=NULL
    WHERE id=? AND ${unused} AND (claim_until IS NULL OR claim_until<=?)
    AND (delivery<>'sending' OR send_started_at<=?)
    AND ${resend?'approved_at IS NOT NULL AND revoked_at IS NULL':'(approved_at IS NULL OR revoked_at IS NOT NULL)'}
    RETURNING email`).bind(now,actor,hash,now+WEEK,now,id,now,now-LEASE).first();
  if(!row)return {id,status:'unavailable'};
  const url=new URL('/account/',env.AUTH_ORIGIN||'https://swordlab.dev');
  // Fragment stays in the browser; the invitation secret is not in the
  // initial HTTP request, access logs or referrer.
  url.hash='waitlist='+token;
  let delivery='sent';
  try{await sendAccountEmail(env,row.email,'invite',url.href);}catch{delivery='failed';}
  await env.AUTH_DB.prepare('UPDATE account_waitlist SET delivery=? WHERE id=? AND token_hash=?').bind(delivery,id,hash).run();
  return {id,status:delivery==='sent'?'invited':'delivery_failed'};
}
export async function revokeWaitlist(db,id,actor,now=Date.now()){
  if(!validId(id)||typeof actor!=='string'||!actor||actor.length>256)throw Error('invalid_waitlist');
  return !!await db.prepare(`UPDATE account_waitlist SET revoked_at=?,revoked_by=?,token_hash=NULL
    WHERE id=? AND approved_at IS NOT NULL AND revoked_at IS NULL AND ${unused}
    AND (claim_until IS NULL OR claim_until<=?) RETURNING id`).bind(now,actor,id,now).first();
}
export async function claimWaitlist(db,token,input,now=Date.now()){
  const email=normalizeWaitlistEmail(input);
  if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||!validWaitlistEmail(email))return null;
  const claim=crypto.randomUUID();
  const row=await db.prepare(`UPDATE account_waitlist SET claim_id=?,claim_until=?
    WHERE email=? AND token_hash=? AND revoked_at IS NULL AND expires_at>? AND ${unused}
    AND (claim_until IS NULL OR claim_until<=?) RETURNING id`).bind(claim,now+LEASE,email,await digest(token),now,now).first();
  return row?{id:row.id,claim,email}:null;
}
export async function inspectWaitlist(db,token,now=Date.now()){
  if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
  return await db.prepare(`SELECT email FROM account_waitlist WHERE token_hash=? AND revoked_at IS NULL AND expires_at>? AND ${unused}`).bind(await digest(token),now).first();
}
export async function releaseWaitlistClaim(db,claim){
  await db.prepare('UPDATE account_waitlist SET claim_id=NULL,claim_until=NULL WHERE id=? AND claim_id=?').bind(claim.id,claim.claim).run();
}
