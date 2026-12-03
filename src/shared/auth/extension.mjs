const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async value => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const clientIdPattern = /^[a-p]{32}$/;
// Reuse the pinned CRX identity from the deployment configuration. Missing or
// malformed configuration fails closed; no production development-ID bypass.
function validClientId(id) {
  return typeof id === 'string' && clientIdPattern.test(id);
}
function validRedirect(id,redirect){
  return validClientId(id)&&redirect===`https://${id}.chromiumapp.org/swordlab`;
}
// Keep the exact redirect and PKCE checks independent of server readiness.
const approvedClient = (id,officialId) => validClientId(officialId) && id===officialId;
export function authorizationFailure(input,officialId) {
  if (!input || !validRedirect(input.client_id,input.redirect_uri) ||
      typeof input.state!=='string' || !tokenPattern.test(input.state) || typeof input.code_challenge!=='string' || !tokenPattern.test(input.code_challenge) ||
      input.code_challenge_method !== 'S256') return {status:400,code:'invalid_request'};
  if (!validClientId(officialId)) return {status:503,code:'account_unavailable'};
  if (!approvedClient(input.client_id,officialId)) return {status:403,code:'unapproved_extension'};
  return null;
}
export function parseAuthorization(input,officialId) {
  return authorizationFailure(input,officialId)?null:input;
}
export async function issueCode(db, input, sessionId, officialId, now = Date.now()) {
  if (authorizationFailure(input,officialId)) return null;
  const code = randomToken();
  await db.batch([
    db.prepare('DELETE FROM extension_code WHERE expires_at <= ?').bind(now),
    db.prepare('INSERT INTO extension_code VALUES (?, ?, ?, ?, ?, ?)').bind(await digest(code), input.client_id, input.redirect_uri, input.code_challenge, sessionId, now+120000)
  ]);
  const redirect = new URL(input.redirect_uri);
  redirect.searchParams.set('code',code);redirect.searchParams.set('state',input.state);
  return redirect.href;
}
export async function exchangeCode(db, input, officialId, now=Date.now()) {
  if (!input || !approvedClient(input.client_id,officialId) || !validRedirect(input.client_id,input.redirect_uri) ||
      typeof input.code!=='string' || !tokenPattern.test(input.code) || typeof input.code_verifier!=='string' || !verifierPattern.test(input.code_verifier)) return null;
  const token = randomToken();
  // Atomically consume a code only for the original client, redirect and PKCE verifier.
  const row = await db.prepare(`DELETE FROM extension_code WHERE code_hash=? AND client_id=? AND redirect_uri=? AND challenge=? AND expires_at>? RETURNING session_id`)
    .bind(await digest(input.code), input.client_id, input.redirect_uri, await digest(input.code_verifier), now).first();
  if (!row) return null;
  const session = await db.prepare('SELECT expiresAt FROM session WHERE id=?').bind(row.session_id).first();
  if (!session) return null;
  const expiry = Math.min(now+7*86400000, new Date(session.expiresAt).getTime());
  if (!Number.isFinite(expiry) || expiry<=now) return null;
  await db.batch([
    db.prepare('DELETE FROM extension_session WHERE expires_at<=?').bind(now),
    db.prepare('INSERT INTO extension_session VALUES (?, ?, ?, ?)').bind(await digest(token),input.client_id,row.session_id,expiry)
  ]);
  return {access_token:token,token_type:'Bearer',expires_at:expiry};
}
export async function extensionPrincipal(db, token, officialId, now=Date.now()) {
  if (!validClientId(officialId) || !tokenPattern.test(token || '')) return null;
  return extensionPrincipalByHash(db,await digest(token),officialId,now);
}
export async function extensionPrincipalByHash(db,hash,officialId,now=Date.now()){
  if(!validClientId(officialId)||typeof hash!=='string')return null;
  const row = await db.prepare(`SELECT u.id,u.name,u.email,s.expiresAt,e.client_id FROM extension_session e
    JOIN session s ON s.id=e.session_id JOIN user u ON u.id=s.userId
    WHERE e.token_hash=? AND e.expires_at>? AND u.emailVerified=1`).bind(hash,now).first();
  if (!row || !approvedClient(row.client_id,officialId) || !(new Date(row.expiresAt).getTime()>now)) return null;
  return {id:row.id,name:row.name,email:row.email};
}
export async function revokeExtension(db, token) {
  if (tokenPattern.test(token || '')) await db.prepare('DELETE FROM extension_session WHERE token_hash=?').bind(await digest(token)).run();
}
