import {ornaActivationRequired} from '../../products/orna/membership.mjs';
import {leaseCapacity,LEASE_TTL,leaseDenied,sessionRequired,renewOnlineLease} from '../../products/orna/online-leases.mjs';
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export const digest = async value => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const ACCESS_TTL=60*60*1000;
const validToken=value=>typeof value==='string'&&tokenPattern.test(value);
const publicUser=row=>({id:row.user_id??row.id,name:row.name,email:row.email});
const deviceResponse=(row,access,refresh)=>({access_token:access,refresh_token:refresh,token_type:'Bearer',expires_at:row.access_expires_at,device_id:row.id,user:publicUser(row)});
const deviceRow=(db,id)=>db.prepare('SELECT d.*,u.name,u.email FROM orna_device_session d JOIN user u ON u.id=d.user_id WHERE d.id=? AND u.emailVerified=1').bind(id).first();
const proposed=input=>validToken(input?.next_access_token)&&validToken(input?.next_refresh_token)&&input.next_access_token!==input.next_refresh_token;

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
export async function exchangeCode(db, input, officialId, now=Date.now(),description=null,authorize=null) {
  if (!input || !approvedClient(input.client_id,officialId) || !validRedirect(input.client_id,input.redirect_uri) ||
      typeof input.code!=='string' || !tokenPattern.test(input.code) || typeof input.code_verifier!=='string' || !verifierPattern.test(input.code_verifier)) return null;
  // Atomically consume a code only for the original client, redirect and PKCE verifier.
  const row = await db.prepare(`DELETE FROM extension_code WHERE code_hash=? AND client_id=? AND redirect_uri=? AND challenge=? AND expires_at>? RETURNING session_id`)
    .bind(await digest(input.code), input.client_id, input.redirect_uri, await digest(input.code_verifier), now).first();
  if (!row) return null;
  const session = await db.prepare('SELECT s.expiresAt,s.userId,u.name,u.email FROM session s JOIN user u ON u.id=s.userId WHERE s.id=? AND u.emailVerified=1').bind(row.session_id).first();
  if (!session) return null;
  const expiry = Math.min(now+7*86400000, new Date(session.expiresAt).getTime());
  if (!Number.isFinite(expiry) || expiry<=now) return null;
  if(authorize&&!await authorize(session.userId))return ornaActivationRequired;
  if(input.session_version!==2)return sessionRequired;
  return issueDevice(db,{...session,id:row.session_id},input.client_id,now,description);
}
export async function issueDevice(db,session,clientId,now,description){
  const device=await prepareDevice(db,session,clientId,now,description);
  return device.response(await device.statement.first());
}
// Compose device creation with another authorized write in a single D1 batch.
export async function prepareDevice(db,session,clientId,now,description,gate={sql:'1',args:[]}){
  const token=randomToken(),refresh=randomToken(),deviceId=crypto.randomUUID(),accessExpiry=now+ACCESS_TTL;
  const capacity=leaseCapacity(session.userId,now);
  const statement=db.prepare(`INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at,lease_expires_at,last_active_at,browser,platform,last_ip)
    SELECT ?,s.userId,?,?,?,?,?,?,?,?,?,? FROM session s JOIN user u ON u.id=s.userId
    WHERE s.id=? AND s.expiresAt=? AND u.emailVerified=1 AND ${capacity.sql} AND (${gate.sql}) RETURNING id,user_id,access_expires_at`)
    .bind(deviceId,clientId,await digest(refresh),await digest(token),accessExpiry,now,now+LEASE_TTL,now,description?.browser??null,description?.platform??null,description?.ip??null,session.id,session.expiresAt,...capacity.args,...gate.args);
  return {id:deviceId,statement,response:created=>created?deviceResponse({...created,name:session.name,email:session.email},token,refresh):leaseDenied};
}
// Upgrade only a live legacy credential. An exact persisted client proposal
// may be replayed after a lost response; a different proposal cannot attach.
export async function upgradeDevice(db,token,input,officialId,now=Date.now(),description=null,authorize=null){
  if(!validToken(token)||!approvedClient(input?.client_id,officialId)||!proposed(input)||token===input.next_access_token||token===input.next_refresh_token)return null;
  const [legacy,access,refresh]=await Promise.all([digest(token),digest(input.next_access_token),digest(input.next_refresh_token)]);
  const read=()=>db.prepare(`SELECT d.*,u.name,u.email FROM orna_device_session d JOIN user u ON u.id=d.user_id
    WHERE d.legacy_hash=? AND d.client_id=? AND d.access_hash=? AND d.refresh_hash=? AND u.emailVerified=1`).bind(legacy,officialId,access,refresh).first();
  const replay=await read();
  if(replay){
    if(authorize&&!await authorize(replay.user_id))return ornaActivationRequired;
    return !await renewOnlineLease(db,replay.user_id,replay.id,now,description)?leaseDenied:deviceResponse(replay,input.next_access_token,input.next_refresh_token);
  }
  const session=await db.prepare(`SELECT s.expiresAt,s.userId FROM extension_session e JOIN session s ON s.id=e.session_id
    JOIN user u ON u.id=s.userId WHERE e.token_hash=? AND e.client_id=? AND e.expires_at>? AND u.emailVerified=1`).bind(legacy,officialId,now).first();
  if(!session||!(new Date(session.expiresAt).getTime()>now))return null;
  if(authorize&&!await authorize(session.userId))return ornaActivationRequired;
  const capacity=leaseCapacity(session.userId,now);
  await db.batch([
    db.prepare(`INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,legacy_hash,created_at,lease_expires_at,last_active_at,browser,platform,last_ip)
      SELECT ?,s.userId,e.client_id,?,?,?,?,?,?,?,?,?,? FROM extension_session e JOIN session s ON s.id=e.session_id JOIN user u ON u.id=s.userId
      WHERE e.token_hash=? AND e.client_id=? AND e.expires_at>? AND s.expiresAt=? AND u.emailVerified=1 AND ${capacity.sql} ON CONFLICT(legacy_hash) DO NOTHING`)
      .bind(crypto.randomUUID(),refresh,access,now+ACCESS_TTL,legacy,now,now+LEASE_TTL,now,description?.browser??null,description?.platform??null,description?.ip??null,legacy,officialId,now,session.expiresAt,...capacity.args),
    db.prepare(`DELETE FROM extension_session WHERE token_hash=? AND EXISTS
      (SELECT 1 FROM orna_device_session WHERE legacy_hash=? AND refresh_hash=? AND access_hash=?)`).bind(legacy,legacy,refresh,access)
  ]);
  const row=await read();return row?deviceResponse(row,input.next_access_token,input.next_refresh_token):leaseDenied;
}
// The client must durably persist both proposed secrets before sending. A CAS
// rotates once; retry of exactly the same proposal returns the same credentials
// and expiry, even after a long outage. Previous refresh alone is never valid.
// Client IDs select the registered credential audience, never a different API.
export const nativeClient='orna-ios-v1';
export async function refreshDevice(db,input,officialId,now=Date.now(),description=null,authorize=null){
  if(!approvedClient(input?.client_id,officialId)&&input?.client_id!==nativeClient)return null;
  return rotateDevice(db,input,input.client_id,now,description,authorize);
}
async function rotateDevice(db,input,officialId,now,description,authorize){
  if(!validToken(input?.refresh_token)||!proposed(input)||
    input.refresh_token===input.next_refresh_token||input.refresh_token===input.next_access_token)return null;
  const [old,access,refresh]=await Promise.all([digest(input.refresh_token),digest(input.next_access_token),digest(input.next_refresh_token)]);
  const candidate=await db.prepare(`SELECT d.id,d.user_id FROM orna_device_session d JOIN user u ON u.id=d.user_id
    WHERE d.refresh_hash=? AND d.client_id=? AND u.emailVerified=1
    AND d.access_hash NOT IN (?,?) AND (d.previous_access_hash IS NULL OR d.previous_access_hash NOT IN (?,?))
    AND (d.previous_refresh_hash IS NULL OR d.previous_refresh_hash NOT IN (?,?))`).bind(old,officialId,access,refresh,access,refresh,access,refresh).first();
  if(candidate&&authorize&&!await authorize(candidate.user_id))return ornaActivationRequired;
  const capacity=candidate?leaseCapacity(candidate.user_id,now):null;
  const changed=await db.prepare(`UPDATE orna_device_session SET previous_refresh_hash=refresh_hash,
    previous_access_hash=access_hash,previous_access_expires_at=access_expires_at,
    refresh_hash=?,access_hash=?,access_expires_at=?,lease_expires_at=?,last_active_at=?,browser=COALESCE(browser,?),platform=COALESCE(platform,?),last_ip=COALESCE(?,last_ip) WHERE refresh_hash=? AND client_id=?
    ${capacity?"AND (lease_expires_at>? OR ("+capacity.sql+"))":"AND 0"}
    AND EXISTS (SELECT 1 FROM user WHERE id=orna_device_session.user_id AND emailVerified=1)
    AND access_hash NOT IN (?,?) AND (previous_access_hash IS NULL OR previous_access_hash NOT IN (?,?))
    AND (previous_refresh_hash IS NULL OR previous_refresh_hash NOT IN (?,?)) RETURNING id`)
    .bind(refresh,access,now+ACCESS_TTL,now+LEASE_TTL,now,description?.browser??null,description?.platform??null,description?.ip??null,old,officialId,...(capacity?[now,...capacity.args]:[]),access,refresh,access,refresh,access,refresh).first();
  const row=changed?await deviceRow(db,changed.id):await db.prepare(`SELECT d.*,u.name,u.email FROM orna_device_session d
    JOIN user u ON u.id=d.user_id WHERE previous_refresh_hash=? AND refresh_hash=? AND access_hash=? AND client_id=? AND u.emailVerified=1`)
    .bind(old,refresh,access,officialId).first();
  // A subsequent rotation or revocation racing this request must not return
  // credentials for a different generation.
  if(row?.refresh_hash===refresh&&row.access_hash===access){
    if(!changed&&authorize&&!await authorize(row.user_id))return ornaActivationRequired;
    if(!changed&&!await renewOnlineLease(db,row.user_id,row.id,now,description))return leaseDenied;
    return deviceResponse(row,input.next_access_token,input.next_refresh_token);
  }
  // Distinguish a valid blocked refresh from malformed, stale or revoked credentials.
  if(candidate){
    const valid=await db.prepare(`SELECT 1 FROM orna_device_session d JOIN user u ON u.id=d.user_id
      WHERE d.id=? AND d.refresh_hash=? AND u.emailVerified=1 AND d.access_hash NOT IN (?,?)
      AND (d.previous_access_hash IS NULL OR d.previous_access_hash NOT IN (?,?))
      AND (d.previous_refresh_hash IS NULL OR d.previous_refresh_hash NOT IN (?,?))`)
      .bind(candidate.id,old,access,refresh,access,refresh,access,refresh).first();
    if(valid)return leaseDenied;
  }
  return null;
}
export async function extensionPrincipal(db, token, officialId, now=Date.now()) {
  if (!validClientId(officialId) || !validToken(token)) return null;
  return extensionPrincipalByHash(db,await digest(token),officialId,now);
}
async function principalRow(db,hash,officialId,now,allowReader=false){
  if((!allowReader&&!validClientId(officialId))||typeof hash!=='string')return null;
  const row=await db.prepare(`SELECT u.id,u.name,u.email,s.expiresAt,e.client_id,NULL AS device_id FROM extension_session e
    JOIN session s ON s.id=e.session_id JOIN user u ON u.id=s.userId
    WHERE e.token_hash=? AND e.expires_at>? AND u.emailVerified=1
    UNION ALL SELECT u.id,u.name,u.email,NULL AS expiresAt,d.client_id,d.id AS device_id FROM orna_device_session d
    JOIN user u ON u.id=d.user_id WHERE u.emailVerified=1 AND
    ((d.access_hash=? AND d.access_expires_at>?) OR (d.previous_access_hash=? AND d.previous_access_expires_at>? AND d.client_id<>?))`).bind(hash,now,hash,now,hash,now,nativeClient).first();
  if(!row||(!approvedClient(row.client_id,officialId)&&!(allowReader&&row.device_id&&row.client_id===nativeClient))||(!row.device_id&&!(new Date(row.expiresAt).getTime()>now)))return null;
  return row;
}
export async function admitDevice(db,token,officialId,now,description,authorize,allowReader){
  if(!validToken(token))return null;
  const hash=await digest(token);
  const row=await principalRow(db,hash,officialId,now,allowReader);
  if(!row)return null;
  const restricted=row.client_id===nativeClient;
  const allowed=await authorize(row.id,restricted);
  if(allowed instanceof Response)return allowed;
  if(!allowed)return ornaActivationRequired;
  if(!row.device_id)return sessionRequired;
  if(!await renewOnlineLease(db,row.id,row.device_id,now,restricted?{ip:description?.ip}:description))return leaseDenied;
  return {user:publicUser(row),session:{hash,device:row.device_id,clientId:row.client_id,restricted}};
}
export async function extensionPrincipalByHash(db,hash,officialId,now=Date.now()){
  const row=await principalRow(db,hash,officialId,now);return row?publicUser(row):null;
}
// Signed PDF tickets and multipart uploads bind to the stable device, not a
// rotating access token. Unupgraded legacy credentials cannot issue tickets.
export async function extensionSessionScope(db,token,officialId,now=Date.now()){
  if(!validToken(token))return null;
  const hash=await digest(token),row=await principalRow(db,hash,officialId,now);
  return row?.device_id&&row.client_id===officialId?'device:'+row.device_id:null;
}
export async function extensionPrincipalByScope(db,scope,officialId,now=Date.now()){
  if(!validClientId(officialId)||typeof scope!=='string')return null;
  if(!scope.startsWith('device:'))return null;
  const row=await deviceRow(db,scope.slice(7));
  return row&&approvedClient(row.client_id,officialId)&&row.lease_expires_at>now?publicUser(row):null;
}
export async function revokeDevice(db,token,input,officialId){
  const native=input?.client_id===nativeClient;
  const access=!native&&validToken(token)?await digest(token):null;
  const refresh=(native||approvedClient(input?.client_id,officialId))&&validToken(input?.refresh_token)?await digest(input.refresh_token):null;
  if(!access&&!refresh)return;
  await db.batch([
    db.prepare('DELETE FROM extension_session WHERE token_hash=?').bind(access),
    db.prepare(`DELETE FROM orna_device_session WHERE client_id=? AND
      ((access_hash=? AND access_expires_at>?) OR (previous_access_hash=? AND previous_access_expires_at>?) OR refresh_hash=?)`).bind(native?nativeClient:officialId??null,access,Date.now(),access,Date.now(),refresh)
  ]);
}
