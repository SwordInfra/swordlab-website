import {decryptRefreshToken,encryptRefreshToken,storageOAuthConfig} from './storage-oauth.mjs';

const ttl=60000, pattern=/^[A-Za-z0-9_-]{43}$/;
const fail=code=>new Error(code);
const text=(v,max=8192)=>typeof v==='string'&&v.length>0&&v.length<=max;
const validProvider=p=>p==='google_drive'||p==='dropbox';
const binding=r=>({userId:r.user_id,provider:r.provider,connectionId:r.connection_id,externalAccountId:r.external_account_id});
const sessionSql=`EXISTS (SELECT 1 FROM session s JOIN user u ON u.id=s.userId WHERE s.id=? AND s.userId=? AND u.emailVerified=1 AND
  (CASE WHEN typeof(s.expiresAt) IN ('integer','real') THEN s.expiresAt ELSE unixepoch(s.expiresAt)*1000 END)>?)`;
async function acquire(db,user,id,now,{session,provider,version}={}){
  if(!text(user,1024)||typeof id!=='string'||!pattern.test(id))throw fail('storage_connection_invalid');
  const op=crypto.randomUUID();
  const extra=session?' AND provider=? AND version=? AND '+sessionSql:'';
  const args=session?[provider,version,session.session.id,user,now]:[];
  const row=await db.prepare(`UPDATE orna_storage_connections SET operation_id=?,operation_until=?
    WHERE user_id=? AND connection_id=? AND status='connected' AND (operation_until IS NULL OR operation_until<=?)${extra}
    RETURNING *`).bind(op,now+ttl,user,id,now,...args).first();
  if(row)return row;
  const current=await db.prepare('SELECT provider,status,version,operation_until FROM orna_storage_connections WHERE user_id=? AND connection_id=?').bind(user,id).first();
  if(!current||current.status!=='connected'||(session&&current.provider!==provider))throw fail('storage_connection_invalid');
  if(session&&current.version!==version)throw fail('storage_connection_changed');
  if(current.operation_until>now)throw fail('storage_connection_busy');
  throw fail('storage_connection_changed');
}
const fence='user_id=? AND connection_id=? AND status=\'connected\' AND version=? AND operation_id=? AND operation_until>?';
const args=(row,now)=>[row.user_id,row.connection_id,row.version,row.operation_id,now];
async function release(db,row){
  await db.prepare('UPDATE orna_storage_connections SET operation_id=NULL,operation_until=NULL WHERE user_id=? AND connection_id=? AND operation_id=?')
    .bind(row.user_id,row.connection_id,row.operation_id).run();
}
async function disconnect(db,row,now){
  const [removed]=await db.batch([
    db.prepare(`UPDATE orna_storage_connections SET status='disconnected',encrypted_refresh_token=NULL,
      updated_at=MAX(updated_at+1,?),version=version+1,operation_id=NULL,operation_until=NULL WHERE ${fence}`).bind(now,...args(row,now)),
    db.prepare(`DELETE FROM orna_storage_oauth_attempts WHERE user_id=? AND provider=?
      AND EXISTS(SELECT 1 FROM orna_storage_connections WHERE connection_id=? AND status='disconnected' AND version=?)`)
      .bind(row.user_id,row.provider,row.connection_id,row.version+1)
  ]);
  if(removed.meta.changes!==1)throw fail('storage_connection_changed');
}
async function post(fetcher,url,options){
  try{return await fetcher(url,{...options,method:'POST',redirect:'error',signal:AbortSignal.timeout(15000)});}
  catch{throw fail('storage_provider_unavailable');}
}
async function bodyJson(response){
  if(!response.body)return null;
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let total=0,body='';
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>65536)throw Error();body+=decoder.decode(value,{stream:true});}
    return JSON.parse(body+decoder.decode());
  }catch{throw fail('storage_provider_unavailable');}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
const form=body=>({headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
async function refresh(env,row,refreshToken,fetcher,{checkScope=true}={}){
  const config=storageOAuthConfig(env,row.provider);
  const response=await post(fetcher,config.token,form({client_id:config.clientId,client_secret:config.clientSecret,grant_type:'refresh_token',refresh_token:refreshToken}));
  const data=await bodyJson(response);
  if(response.status===400&&data?.error==='invalid_grant')throw fail('storage_authorization_required');
  if(!response.ok||!text(data?.access_token)||typeof data.token_type!=='string'||data.token_type.toLowerCase()!=='bearer'||
    !Number.isSafeInteger(data.expires_in)||data.expires_in<=0||data.expires_in>86400||
    (data.refresh_token!==undefined&&!text(data.refresh_token)))throw fail('storage_provider_unavailable');
  if(checkScope&&data.scope!==undefined){
    const granted=typeof data.scope==='string'?new Set(data.scope.split(/\s+/).filter(Boolean)):new Set();
    const required=config.scope.split(' ');
    if(granted.size!==required.length||required.some(s=>!granted.has(s)))throw fail('storage_scope_invalid');
  }
  return data;
}

// Access tokens are returned only to trusted server-side adapters. No durable
// access token cache yet. Callers must check the version before each use.
export async function storageAccessCurrent(db,user,id,version,now=Date.now()){
  const row=await db.prepare(`SELECT 1 AS valid FROM orna_storage_connections WHERE user_id=? AND connection_id=? AND version=?
    AND status='connected' AND (operation_until IS NULL OR operation_until<=?)`).bind(user,id,version,now).first();
  return !!row;
}
export async function refreshStorageAccess(db,env,ring,user,id,fetcher=fetch,clock=Date.now){
  const row=await acquire(db,user,id,clock());
  try{
    const original=await decryptRefreshToken(ring.keys,binding(row),row.encrypted_refresh_token);
    let data;
    try{data=await refresh(env,row,original,fetcher);}
    catch(e){if(['storage_authorization_required','storage_scope_invalid'].includes(e.message)){await disconnect(db,row,clock());throw fail('storage_authorization_required');}throw e;}
    const rotated=data.refresh_token!==undefined&&data.refresh_token!==original;
    const encrypted=rotated?await encryptRefreshToken(ring.keys,ring.version,binding(row),data.refresh_token):row.encrypted_refresh_token;
    const now=clock();
    const changed=await db.prepare(`UPDATE orna_storage_connections SET encrypted_refresh_token=?,version=version+?,
      updated_at=CASE WHEN ?=1 THEN MAX(updated_at+1,?) ELSE updated_at END,operation_id=NULL,operation_until=NULL WHERE ${fence}`)
      .bind(encrypted,Number(rotated),Number(rotated),now,...args(row,now)).run();
    if(changed.meta.changes!==1)throw fail('storage_connection_changed');
    return {accessToken:data.access_token,expiresAt:now+data.expires_in*1000,version:row.version+Number(rotated),provider:row.provider};
  }finally{await release(db,row);}
}

export async function revokeStorageAccess(db,env,ring,session,provider,id,version,fetcher=fetch,clock=Date.now){
  if(!session?.user?.emailVerified||!session.session?.id||!validProvider(provider)||!Number.isSafeInteger(version)||version<1)throw fail('storage_connection_invalid');
  const row=await acquire(db,session.user.id,id,clock(),{session,provider,version});
  try{
    const original=await decryptRefreshToken(ring.keys,binding(row),row.encrypted_refresh_token);
    storageOAuthConfig(env,provider);
    if(provider==='google_drive'){
      const response=await post(fetcher,'https://oauth2.googleapis.com/revoke',form({token:original}));
      if(!response.ok){
        const data=await bodyJson(response);
        if(response.status!==400||data?.error!=='invalid_token')throw fail('storage_provider_unavailable');
        // A lost successful revoke response can leave an already invalid grant.
        // Confirm through refresh, not an arbitrary HTTP 400.
        try{await refresh(env,row,original,fetcher,{checkScope:false});throw fail('storage_provider_unavailable');}
        catch(e){if(e.message!=='storage_authorization_required')throw e;}
      }else await response.body?.cancel();
    }else{
      let data;
      try{data=await refresh(env,row,original,fetcher,{checkScope:false});}
      catch(e){if(e.message!=='storage_authorization_required')throw e;}
      if(data){
        // Persist a rotated refresh token before revocation, so a failed
        // revoke can safely be retried with the current grant.
        if(data.refresh_token&&data.refresh_token!==original){
          const encrypted=await encryptRefreshToken(ring.keys,ring.version,binding(row),data.refresh_token);
          const updated=await db.prepare(`UPDATE orna_storage_connections SET encrypted_refresh_token=? WHERE ${fence}`).bind(encrypted,...args(row,clock())).run();
          if(updated.meta.changes!==1)throw fail('storage_connection_changed');
        }
        const response=await post(fetcher,'https://api.dropboxapi.com/2/auth/token/revoke',{headers:{Authorization:'Bearer '+data.access_token}});
        if(!response.ok)throw fail('storage_provider_unavailable');
        await response.body?.cancel();
      }
    }
    await disconnect(db,row,clock());
    return true;
  }finally{await release(db,row);}
}
