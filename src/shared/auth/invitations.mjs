const DAY=86400000;
// The existing expiry column is NOT NULL. Test codes have no effective expiry.
const NEVER=253402300799999;
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const validCode=value=>typeof value==='string'&&/^[A-Z2-9]{24}$/.test(value);
const normalizeEmail=value=>typeof value==='string'?value.trim().toLowerCase():'';
const validEmail=value=>value.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const digest=async code=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code))),x=>x.toString(16).padStart(2,'0')).join('');
export const inviteRequired=env=>env.ACCOUNT_INVITE_ONLY==='true';
export async function issueInvitation(db,actor,days=7,now=Date.now(),test=false){
 if(typeof actor!=='string'||!actor||actor.length>256||!Number.isSafeInteger(days)||days<1||days>30||typeof test!=='boolean')throw Error('invalid_invitation');
 const code=Array.from(crypto.getRandomValues(new Uint8Array(24)),x=>alphabet[x&31]).join('');
 const id=crypto.randomUUID(),expires_at=test?NEVER:now+days*DAY;
 await db.prepare('INSERT INTO account_invitations(id,code_hash,created_at,expires_at,created_by,is_test) VALUES (?,?,?,?,?,?)').bind(id,await digest(code),now,expires_at,actor,test?1:0).run();
 return {id,code,expires_at:test?null:expires_at,test};
}
export async function claimInvitation(db,input,email,now=Date.now()){
 const code=typeof input==='string'?input.trim().toUpperCase():'';
 email=normalizeEmail(email);
 if(!validCode(code)||!validEmail(email))return false;
 // First claim binds exactly one normalized email in a single atomic UPDATE.
 // Allow the same email to retry if auth/account creation or delivery failed.
 // Never release a claim to another email after an ambiguous auth result.
 // Reusable test codes never bind to a claimant. All signup security checks
 // still run through the same Worker route.
 const hash=await digest(code);
 const reusable=await db.prepare('SELECT id FROM account_invitations WHERE code_hash=? AND is_test=1 AND revoked_at IS NULL').bind(hash).first();
 if(reusable)return true;
 const claimed=await db.prepare(`UPDATE account_invitations
 SET claimed_email=COALESCE(claimed_email,?),claimed_at=COALESCE(claimed_at,?)
 WHERE code_hash=? AND is_test=0 AND revoked_at IS NULL AND expires_at>?
 AND (claimed_email=? OR (claimed_email IS NULL AND NOT EXISTS(SELECT 1 FROM user WHERE lower(email)=?)))
 RETURNING id`).bind(email,now,hash,now,email,email).first();
 return !!claimed;
}
export async function revokeInvitation(db,id,actor,now=Date.now()){
 if(typeof id!=='string'||!id||id.length>80||typeof actor!=='string'||!actor||actor.length>256)throw Error('invalid_invitation');
 const row=await db.prepare('UPDATE account_invitations SET revoked_at=?,revoked_by=? WHERE id=? AND revoked_at IS NULL RETURNING id').bind(now,actor,id).first();
 return !!row;
}
export async function listInvitations(db,limit=50,page=1,now=Date.now()){
 if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(page)||page<1||page>1000000)throw Error('invalid_invitation');
 const [count,result]=await db.batch([
  db.prepare('SELECT COUNT(*) AS total FROM account_invitations'),
  db.prepare(`SELECT i.id,i.created_at,CASE WHEN i.is_test=1 THEN NULL ELSE i.expires_at END AS expires_at,i.is_test,i.claimed_email,i.claimed_at,i.revoked_at,
  CASE WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.is_test=1 THEN 'available' WHEN u.id IS NOT NULL THEN 'used' WHEN i.expires_at<=? THEN 'expired' WHEN i.claimed_at IS NOT NULL THEN 'claimed' ELSE 'available' END AS status
  FROM account_invitations i LEFT JOIN user u ON u.email=i.claimed_email
  ORDER BY i.created_at DESC,i.id DESC LIMIT ? OFFSET ?`).bind(now,limit,(page-1)*limit)
 ]);
 return {invitations:result.results.map(({is_test,...item})=>({...item,test:is_test===1})),total:count.results[0].total,page,limit};
}
