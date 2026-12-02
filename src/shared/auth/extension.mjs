const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async value => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const clientIdPattern = /^[a-p]{32}$/;
export const SAFARI_CLIENT='orna-safari';
export const SAFARI_REDIRECT='https://swordlab.dev/account/orna-safari-callback/';
// Store identity verification is deferred until the official Chrome/Edge IDs
// are assigned (issue #22). Keep the ID format and exact callback binding.
function validClientId(id) {
  return typeof id === 'string' && (clientIdPattern.test(id)||id===SAFARI_CLIENT);
}
function validRedirect(id,redirect){
  return validClientId(id)&&redirect===(id===SAFARI_CLIENT?SAFARI_REDIRECT:`https://${id}.chromiumapp.org/swordlab`);
}
// Keep the exact redirect and PKCE checks independent of server readiness.
export function authorizationFailure(input) {
  if (!input || !validRedirect(input.client_id,input.redirect_uri) ||
      typeof input.state!=='string' || !tokenPattern.test(input.state) || typeof input.code_challenge!=='string' || !tokenPattern.test(input.code_challenge) ||
      input.code_challenge_method !== 'S256') return {status:400,code:'invalid_request'};
  return null;
}
export function parseAuthorization(input) {
  return authorizationFailure(input)?null:input;
}
export async function issueCode(db, input, sessionId, now = Date.now()) {
  const code = randomToken();
  await db.batch([
    db.prepare('DELETE FROM extension_code WHERE expires_at <= ?').bind(now),
    db.prepare('INSERT INTO extension_code VALUES (?, ?, ?, ?, ?, ?)').bind(await digest(code), input.client_id, input.redirect_uri, input.code_challenge, sessionId, now+120000)
  ]);
  const redirect = new URL(input.redirect_uri);
  if(input.client_id===SAFARI_CLIENT)redirect.hash=new URLSearchParams({code,state:input.state}).toString();
  else{redirect.searchParams.set('code',code);redirect.searchParams.set('state',input.state);}
  return redirect.href;
}
export async function exchangeCode(db, input, now=Date.now()) {
  if (!input || !validRedirect(input.client_id,input.redirect_uri) ||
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
export async function extensionPrincipal(db, token, now=Date.now()) {
  if (!tokenPattern.test(token || '')) return null;
  return extensionPrincipalByHash(db,await digest(token),now);
}
export async function extensionPrincipalByHash(db,hash,now=Date.now()){
  if(typeof hash!=='string')return null;
  const row = await db.prepare(`SELECT u.id,u.name,u.email,s.expiresAt,e.client_id FROM extension_session e
    JOIN session s ON s.id=e.session_id JOIN user u ON u.id=s.userId
    WHERE e.token_hash=? AND e.expires_at>? AND u.emailVerified=1`).bind(hash,now).first();
  if (!row || !validClientId(row.client_id) || !(new Date(row.expiresAt).getTime()>now)) return null;
  return {id:row.id,name:row.name,email:row.email};
}
export async function revokeExtension(db, token) {
  if (tokenPattern.test(token || '')) await db.prepare('DELETE FROM extension_session WHERE token_hash=?').bind(await digest(token)).run();
}
