// Internal product lifecycle primitive, not an authorization endpoint.
// Admission must be checked atomically with activation by its caller.
export async function ornaMembershipCutover(db){
  const row=await db.prepare('SELECT cutover_at FROM orna_membership_cutover WHERE id=1').first();
  return row?.cutover_at??null;
}
export async function getOrnaMembership(db,userId){
  return db.prepare('SELECT user_id,activated_at,source FROM orna_memberships WHERE user_id=?').bind(userId).first();
}

// Exposed as a prepared statement for composition into a transactional D1
// batch. An admission route must NOT call this after a separate, racy
// eligibility read; it must guard authorization and consumption in the same
// transaction (the next admission task owns that integration).
export function prepareOrnaActivation(db,userId,now=Date.now()){
  if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-604800000)throw Error('invalid_activation_time');
  return db.prepare(`INSERT INTO orna_memberships(user_id,activated_at,source)
    SELECT id,?,'activation' FROM user WHERE id=? AND emailVerified=1
    AND EXISTS (SELECT 1 FROM orna_membership_cutover WHERE id=1 AND cutover_at<=?)
    ON CONFLICT(user_id) DO NOTHING`).bind(now,userId,now);
}

// For internal use only, once admission has been authorized by the transaction.
// No route is wired to this primitive in the staged foundation.
export async function activateOrnaMembership(db,userId,now=Date.now()){
  const [,result]=await db.batch([
    prepareOrnaActivation(db,userId,now),
    db.prepare(`SELECT m.user_id,m.activated_at,m.source FROM orna_memberships m
      JOIN user u ON u.id=m.user_id WHERE m.user_id=? AND u.emailVerified=1`).bind(userId)
  ]);
  return result.results[0]??null;
}

// The durable database boundary, not an environment feature flag, governs
// product authorization. A missing/invalid admission mode cannot undo it.
export const ornaActivationRequired=Object.freeze({
  error:'orna_activation_required',
  schema_version:1,
  activation_url:'https://swordlab.dev/products/orna/activate/'
});
export async function ornaProductAccessAllowed(env,userId){
  const db=env.AUTH_DB;
  // Before migration, preserve existing production access only when neither
  // foundation table exists and admission is unconfigured. Do not cache
  // this absence: the next request may observe a migrated database.
  if(env.ORNA_ADMISSION_MODE===undefined){
    const tables=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('orna_membership_cutover','orna_memberships')").all();
    if(!tables.results.length)return true;
    if(tables.results.length!==2)throw Error('membership_unavailable');
  }
  // A configured deployment (or an existing foundation) fails closed on
  // any database failure. Membership enforcement is independent of mode.
  const row=await membershipStatement(db,userId).first();
  if(!row)throw Error('membership_unavailable');
  return !row.enforced||!!row.member;
}

export function membershipStatement(db,userId){
  return db.prepare(`SELECT
    EXISTS(SELECT 1 FROM orna_membership_cutover WHERE id=1) AS enforced,
    EXISTS(SELECT 1 FROM orna_memberships WHERE user_id=?) AS member`).bind(userId);
}
