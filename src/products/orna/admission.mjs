import {digest,randomToken} from '../../shared/auth/extension.mjs';
import {sendAccountEmail} from '../../shared/auth/email.mjs';
import {normalizeWaitlistEmail,validWaitlistEmail,allowWaitlistRequest} from './waitlist-rate.mjs';
import {ornaMembershipCutover} from './membership.mjs';
import {readingBatch} from './reading-reset.mjs';

const WEEK=604800000,LEASE=300000;
export const admissionBase='/api/products/orna/admission/v1';
export const adminAdmissionPath='/admin/api/orna/waitlist';
const validToken=token=>typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(token);
const validId=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
const validActor=actor=>typeof actor==='string'&&actor.length>0&&actor.length<=256;
const unused=`consumed_at IS NULL AND NOT EXISTS(SELECT 1 FROM user u JOIN orna_memberships m ON m.user_id=u.id WHERE lower(u.email)=orna_waitlist.email)`;
const approved=`w.consumed_at IS NULL AND w.revoked_at IS NULL AND w.approved_at IS NOT NULL AND w.delivery='sent' AND w.expires_at>?`;

export async function admissionMode(env){
  // Existing production consoles now discover this API even before the
  // staged migration. Only a completely absent, unconfigured foundation
  // is a legacy deployment; partial schema/configuration fails closed.
  if(env.ORNA_ADMISSION_MODE===undefined){
    const tables=await env.AUTH_DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('orna_membership_cutover','orna_memberships')").all();
    if(!tables.results.length)return null;
    if(tables.results.length!==2)throw Error('admission_unavailable');
  }
  if(await ornaMembershipCutover(env.AUTH_DB)===null)return null;
  if(!['waitlist','open'].includes(env.ORNA_ADMISSION_MODE))throw Error('admission_unavailable');
  return env.ORNA_ADMISSION_MODE;
}
export async function allowOrnaApplication(env,ip,now=Date.now()){
  // Reuse the bounded rate-counter store; isolate the namespace from legacy account applications.
  return allowWaitlistRequest(env.AUTH_DB,await digest(env.BETTER_AUTH_SECRET+':orna-waitlist:'+ip),now);
}
export async function joinOrnaWaitlist(db,input,now=Date.now()){
  const email=normalizeWaitlistEmail(input);
  if(!validWaitlistEmail(email))throw Error('invalid_waitlist');
  await db.prepare(`INSERT INTO orna_waitlist(id,email,requested_at)
    SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM user u JOIN orna_memberships m ON m.user_id=u.id WHERE lower(u.email)=?)
    ON CONFLICT(email) DO NOTHING`).bind(crypto.randomUUID(),email,now,email).run();
  return {ok:true};
}
const statusSQL=`CASE WHEN w.consumed_at IS NOT NULL OR EXISTS(SELECT 1 FROM user u JOIN orna_memberships m ON m.user_id=u.id WHERE lower(u.email)=w.email) THEN 'activated'
 WHEN w.revoked_at IS NOT NULL THEN 'revoked'
 WHEN w.approved_at IS NULL THEN 'pending'
 WHEN w.expires_at<=? THEN 'expired'
 WHEN w.delivery='failed' THEN 'delivery_failed'
 WHEN w.delivery='sending' THEN 'sending'
 ELSE 'invited' END`;
export async function listOrnaWaitlist(db,{limit=50,page=1,search='',status='all'}={},now=Date.now()){
  if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(page)||page<1||page>1000000||typeof search!=='string'||search.length>254||!['all','pending','invited','activated','expired','revoked','delivery_failed','sending'].includes(status))throw Error('invalid_waitlist');
  const base=`SELECT w.id,w.email,w.requested_at,w.approved_at,w.expires_at,w.delivery,w.revoked_at,w.consumed_at,${statusSQL} AS status FROM orna_waitlist w`;
  const filter="WHERE (?='' OR instr(email,?)>0) AND (?='all' OR status=?)";
  const q=search.trim().toLowerCase(),params=[now,q,q,status,status];
  const [count,rows]=await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM (${base}) ${filter}`).bind(...params),
    db.prepare(`SELECT * FROM (${base}) ${filter} ORDER BY requested_at DESC,id DESC LIMIT ? OFFSET ?`).bind(...params,limit,(page-1)*limit)
  ]);
  return {entries:rows.results,total:count.results[0].total,page,limit};
}
export async function inviteOrnaWaitlist(env,id,actor,{resend=false,now=Date.now()}={}){
  if(!validId(id)||!validActor(actor))throw Error('invalid_waitlist');
  if(!env.EMAIL?.send)throw Error('email_unavailable');
  const token=randomToken(),hash=await digest(token);
  const row=await env.AUTH_DB.prepare(`UPDATE orna_waitlist SET
    approved_at=COALESCE(approved_at,?),approved_by=COALESCE(approved_by,?),
    token_hash=?,expires_at=?,delivery='sending',send_started_at=?,revoked_at=NULL,revoked_by=NULL
    WHERE id=? AND ${unused} AND (delivery<>'sending' OR send_started_at<=?)
    AND ${resend?'approved_at IS NOT NULL AND revoked_at IS NULL':'(approved_at IS NULL OR revoked_at IS NOT NULL)'}
    RETURNING email`).bind(now,actor,hash,now+WEEK,now,id,now-LEASE).first();
  if(!row)return {id,status:'unavailable'};
  const url=new URL('/products/orna/activate/',env.AUTH_ORIGIN||'https://swordlab.dev');
  url.hash='waitlist='+token;
  let delivery='sent';
  try{await sendAccountEmail(env,row.email,'ornaInvite',url.href);}catch{delivery='failed';}
  // Revocation or another rotation during delivery wins.
  const result=await env.AUTH_DB.prepare('UPDATE orna_waitlist SET delivery=? WHERE id=? AND token_hash=? AND consumed_at IS NULL AND revoked_at IS NULL RETURNING id').bind(delivery,id,hash).first();
  return {id,status:!result?'unavailable':delivery==='sent'?'invited':'delivery_failed'};
}
export async function addAndInviteOrnaWaitlist(env,input,actor){
  const email=normalizeWaitlistEmail(input);
  await joinOrnaWaitlist(env.AUTH_DB,email);
  const row=await env.AUTH_DB.prepare(`SELECT id FROM orna_waitlist WHERE email=? AND ${unused}`).bind(email).first();
  return row?inviteOrnaWaitlist(env,row.id,actor):{status:'unavailable'};
}
export async function revokeOrnaWaitlist(db,id,actor,now=Date.now()){
  if(!validId(id)||!validActor(actor))throw Error('invalid_waitlist');
  return !!await db.prepare(`UPDATE orna_waitlist SET revoked_at=?,revoked_by=?,token_hash=NULL
    WHERE id=? AND approved_at IS NOT NULL AND revoked_at IS NULL AND ${unused} RETURNING id`).bind(now,actor,id).first();
}
export async function inspectOrnaInvitation(db,token,now=Date.now()){
  if(!validToken(token))return false;
  return !!await db.prepare(`SELECT 1 FROM orna_waitlist w WHERE w.token_hash=? AND ${approved}
    AND NOT EXISTS(SELECT 1 FROM user u JOIN orna_memberships m ON m.user_id=u.id WHERE lower(u.email)=w.email)`).bind(await digest(token),now).first();
}
export async function getOrnaAdmission(db,userId,mode,now=Date.now()){
  const row=await db.prepare(`SELECT m.activated_at,m.source,w.expires_at,
    CASE WHEN m.user_id IS NOT NULL THEN 'activated'
      WHEN ?='open' THEN 'approved'
      WHEN w.id IS NULL THEN 'not_applied'
      WHEN w.consumed_at IS NOT NULL OR w.revoked_at IS NOT NULL THEN 'revoked'
      WHEN w.approved_at IS NULL THEN 'pending'
      WHEN w.expires_at<=? THEN 'expired'
      WHEN w.delivery='sent' THEN 'approved'
      ELSE 'pending' END AS status
    FROM user u LEFT JOIN orna_memberships m ON m.user_id=u.id
    LEFT JOIN orna_waitlist w ON w.email=lower(u.email)
    WHERE u.id=? AND u.emailVerified=1`).bind(mode,now,userId).first();
  return row?{mode,status:row.status,membership:row.source?{activated_at:row.activated_at,source:row.source}:null,
    expires_at:row.status==='approved'&&mode==='waitlist'?row.expires_at:null}:null;
}
export async function activateOrnaAdmission(db,userId,mode,token,now=Date.now(),resetVersion){
  if(!['waitlist','open'].includes(mode)||!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-WEEK)throw Error('invalid_activation');
  // The verified account email itself is proof of identity for console
  // activation. A supplied link must additionally match its current digest.
  const hash=token===undefined?null:validToken(token)?await digest(token):'invalid';
  const statements=[
    db.prepare(`INSERT INTO orna_memberships(user_id,activated_at,source)
      SELECT u.id,?,'activation' FROM user u WHERE u.id=? AND u.emailVerified=1
      AND EXISTS(SELECT 1 FROM orna_membership_cutover WHERE id=1 AND cutover_at<=?)
      AND (?='open' OR EXISTS(SELECT 1 FROM orna_waitlist w WHERE w.email=lower(u.email)
        AND ${approved} AND (? IS NULL OR w.token_hash=?)))
      ON CONFLICT(user_id) DO NOTHING`).bind(now,userId,now,mode,now,hash,hash),
    db.prepare(`SELECT m.activated_at,m.source FROM orna_memberships m JOIN user u ON u.id=m.user_id
      WHERE u.id=? AND u.emailVerified=1`).bind(userId)
  ];
  const [,result]=await (resetVersion===undefined?db.batch(statements):readingBatch(db,userId,resetVersion,statements));
  const membership=result.results[0];
  return membership?{mode,status:'activated',membership,expires_at:null}:null;
}
