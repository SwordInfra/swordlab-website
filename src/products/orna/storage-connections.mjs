import {authorizationUrl,createOAuthAttempt,encryptRefreshToken,storageOAuthConfig} from './storage-oauth.mjs';
import {digest} from '../../shared/auth/extension.mjs';

const ttl=10*60*1000;
const providerValid=p=>p==='google_drive'||p==='dropbox';
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const validSession=s=>Boolean(s?.user?.emailVerified&&typeof s.user.id==='string'&&s.user.id&&typeof s.session?.id==='string'&&s.session.id);
const text=(value,max=1024)=>typeof value==='string'&&value.length>0&&value.length<=max;
const liveSession=`EXISTS (SELECT 1 FROM session s JOIN user u ON u.id=s.userId
 WHERE s.id=? AND s.userId=? AND u.emailVerified=1
 AND (CASE WHEN typeof(s.expiresAt) IN ('integer','real') THEN s.expiresAt ELSE unixepoch(s.expiresAt)*1000 END)>?)`;
const sessionArgs=(session,now)=>[session.session.id,session.user.id,now];

export async function beginStorageAuthorization(db,env,session,provider,now=Date.now()){
  if(!validSession(session))throw Error('storage_oauth_session_invalid');
  const attempt=await createOAuthAttempt();
  const url=authorizationUrl(env,provider,attempt);
  const result=await db.prepare(`INSERT INTO orna_storage_oauth_attempts(user_id,provider,session_id,state_hash,verifier,expires_at)
    SELECT ?,?,?,?,?,? WHERE ${liveSession}
    AND NOT EXISTS(SELECT 1 FROM orna_storage_connections WHERE user_id=? AND provider=? AND operation_until>?)
    ON CONFLICT(user_id,provider) DO UPDATE SET session_id=excluded.session_id,state_hash=excluded.state_hash,
      verifier=excluded.verifier,expires_at=excluded.expires_at,consumed=0`)
    .bind(session.user.id,provider,session.session.id,attempt.stateHash,attempt.verifier,now+ttl,...sessionArgs(session,now),session.user.id,provider,now).run();
  if(result.meta.changes!==1)throw Error('storage_oauth_session_invalid');
  return url;
}
export async function consumeStorageAuthorization(db,session,provider,state,now=Date.now()){
  if(!validSession(session)||!providerValid(provider)||typeof state!=='string'||!tokenPattern.test(state))return null;
  const stateHash=await digest(state);
  const row=await db.prepare(`UPDATE orna_storage_oauth_attempts SET consumed=1
    WHERE user_id=? AND provider=? AND session_id=? AND state_hash=? AND expires_at>? AND consumed=0 AND ${liveSession}
    RETURNING verifier,expires_at`).bind(session.user.id,provider,session.session.id,stateHash,now,...sessionArgs(session,now)).first();
  return row?{userId:session.user.id,sessionId:session.session.id,provider,stateHash,verifier:row.verifier}:null;
}

// Only called with identity obtained from the provider API after a successful
// exchange. A newer attempt, revocation or expired/deleted web session fences
// publication. Stable per-owner/provider/account identity preserves locators.
export async function saveStorageConnection(db,keys,keyVersion,session,attempt,identity,now=Date.now()){
  if(!validSession(session)||!attempt||!providerValid(attempt.provider)||attempt.userId!==session.user.id||
    attempt.sessionId!==session.session.id||!tokenPattern.test(attempt.stateHash||'')||
    !text(identity?.externalAccountId)||!text(identity?.displayIdentity)||!text(identity?.refreshToken,8192))return false;
  const {provider,stateHash}=attempt,userId=session.user.id,externalAccountId=identity.externalAccountId;
  const connectionId=await digest(JSON.stringify(['orna-storage-connection-v1',userId,provider,externalAccountId]));
  const encrypted=await encryptRefreshToken(keys,keyVersion,{userId,provider,connectionId,externalAccountId},identity.refreshToken);
  const [saved]=await db.batch([
    db.prepare(`INSERT INTO orna_storage_connections(connection_id,user_id,provider,external_account_id,display_identity,status,encrypted_refresh_token,updated_at)
      SELECT ?,?,?,?,?,'connected',?,? WHERE ${liveSession}
      AND EXISTS(SELECT 1 FROM orna_storage_oauth_attempts WHERE user_id=? AND provider=? AND session_id=? AND state_hash=? AND consumed=1 AND expires_at>?)
      AND NOT EXISTS(SELECT 1 FROM orna_storage_connections WHERE user_id=? AND provider=? AND status='connected' AND (connection_id<>? OR operation_until>?))
      AND NOT EXISTS(SELECT 1 FROM orna_storage_connections WHERE provider=? AND external_account_id=? AND status='connected' AND user_id<>?)
      ON CONFLICT(connection_id) DO UPDATE SET display_identity=excluded.display_identity,status='connected',
      encrypted_refresh_token=excluded.encrypted_refresh_token,updated_at=MAX(orna_storage_connections.updated_at+1,excluded.updated_at),
      version=orna_storage_connections.version+1,operation_id=NULL,operation_until=NULL`)
      .bind(connectionId,userId,provider,externalAccountId,identity.displayIdentity,encrypted,now,...sessionArgs(session,now),
      userId,provider,session.session.id,stateHash,now,userId,provider,connectionId,now,provider,externalAccountId,userId),
    db.prepare('DELETE FROM orna_storage_oauth_attempts WHERE user_id=? AND provider=? AND session_id=? AND state_hash=? AND consumed=1')
      .bind(userId,provider,session.session.id,stateHash)
  ]);
  return saved.meta.changes===1;
}
export const connectionsStatement=(db,userId)=>db.prepare('SELECT connection_id,provider,display_identity,status,updated_at,version FROM orna_storage_connections WHERE user_id=? ORDER BY provider,updated_at DESC,connection_id').bind(userId);
export async function listStorageConnections(db,userId){
  const {results}=await connectionsStatement(db,userId).all();
  return results;
}
// Local credential removal only; provider token revocation will be handled
// by the authenticated revoke endpoint. No file deletion or provider switch.
export async function disconnectStorageConnection(db,userId,provider,connectionId,now=Date.now()){
  if(!providerValid(provider)||!text(userId)||!tokenPattern.test(connectionId||''))return false;
  const [,removed]=await db.batch([
    db.prepare(`DELETE FROM orna_storage_oauth_attempts WHERE user_id=? AND provider=?
      AND EXISTS(SELECT 1 FROM orna_storage_connections WHERE user_id=? AND provider=? AND connection_id=? AND status='connected' AND (operation_until IS NULL OR operation_until<=?))`)
      .bind(userId,provider,userId,provider,connectionId,now),
    db.prepare(`UPDATE orna_storage_connections SET status='disconnected',encrypted_refresh_token=NULL,
      updated_at=MAX(updated_at+1,?),version=version+1,operation_id=NULL,operation_until=NULL WHERE user_id=? AND provider=? AND connection_id=? AND status='connected' AND (operation_until IS NULL OR operation_until<=?)`)
      .bind(now,userId,provider,connectionId,now)
  ]);
  return removed.meta.changes===1;
}

async function providerJson(fetcher,url,options){
  try{
    const response=await fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok||!response.body)throw Error();
    const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
    let size=0,body='';
    try{
      for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536)throw Error();body+=decoder.decode(value,{stream:true});}
      return JSON.parse(body+decoder.decode());
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  }catch{throw Error('storage_oauth_exchange_failed');}
}
export async function exchangeStorageCode(env,provider,code,verifier,fetcher=fetch){
  if(!providerValid(provider)||!text(code,8192)||!tokenPattern.test(verifier||''))throw Error('storage_oauth_exchange_failed');
  const config=storageOAuthConfig(env,provider),{clientId,clientSecret}=config;
  if(!text(clientId)||!text(clientSecret))throw Error('storage_oauth_unconfigured');
  const token=await providerJson(fetcher,config.token,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:config.redirectUri})});
  if(!text(token?.access_token,8192)||!text(token?.refresh_token,8192)||typeof token.token_type!=='string'||token.token_type.toLowerCase()!=='bearer')throw Error('storage_oauth_exchange_failed');
  const granted=typeof token.scope==='string'?new Set(token.scope.split(/\s+/).filter(Boolean)):new Set();
  const required=config.scope.split(' ');
  if(granted.size!==required.length||required.some(scope=>!granted.has(scope)))throw Error('storage_oauth_scope_invalid');
  const google=provider==='google_drive';
  const account=await providerJson(fetcher,config.account,{method:google?'GET':'POST',headers:{Authorization:'Bearer '+token.access_token}});
  const externalAccountId=google?account?.user?.permissionId:account?.account_id;
  const displayIdentity=google?(account?.user?.emailAddress||account?.user?.displayName):account?.email;
  if(!text(externalAccountId)||(!google&&token.account_id&&token.account_id!==externalAccountId)||!text(displayIdentity))throw Error('storage_oauth_exchange_failed');
  return {externalAccountId,displayIdentity,refreshToken:token.refresh_token};
}

// HTTP handlers must supply their verified web session, never user/session IDs
// from the callback query. Re-check the clock and live session after exchange.
export async function completeStorageAuthorization(db,env,keys,keyVersion,session,provider,state,code,fetcher=fetch,clock=Date.now){
  if(!text(code,8192))return false;
  const attempt=await consumeStorageAuthorization(db,session,provider,state,clock());
  if(!attempt)return false;
  const identity=await exchangeStorageCode(env,provider,code,attempt.verifier,fetcher);
  return saveStorageConnection(db,keys,keyVersion,session,attempt,identity,clock());
}
