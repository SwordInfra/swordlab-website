import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {refreshStorageAccess,revokeStorageAccess,storageAccessCurrent} from '../src/products/orna/storage-token-lifecycle.mjs';
import {encryptRefreshToken,decryptRefreshToken} from '../src/products/orna/storage-oauth.mjs';
import {beginStorageAuthorization,consumeStorageAuthorization,saveStorageConnection} from '../src/products/orna/storage-connections.mjs';

const now=1700000000000,clock=()=>now,keys={v1:Buffer.alloc(32,7).toString('base64url')},ring={keys,version:'v1'};
const env={ORNA_GOOGLE_DRIVE_CLIENT_ID:'g',ORNA_GOOGLE_DRIVE_CLIENT_SECRET:'gs',ORNA_DROPBOX_CLIENT_ID:'d',ORNA_DROPBOX_CLIENT_SECRET:'ds'};
const session={user:{id:'a',emailVerified:true},session:{id:'sa'}};
const id='a'.repeat(43);
async function setup(provider='google_drive'){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for(const file of ['0001_auth','0046_orna_storage_connections','0047_orna_storage_operation_lease']){
    sqlite.exec(await readFile(new URL('../migrations/auth/'+file+'.sql',import.meta.url),'utf8'));
  }
  sqlite.prepare("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('a','A','a@test',1,?,?),('b','B','b@test',1,?,?)").run(now,now,now,now);
  sqlite.prepare("INSERT INTO session(id,userId,token,expiresAt,createdAt,updatedAt) VALUES ('sa','a','sa',?,?,?)").run(now+3600000,now,now);
  const binding={userId:'a',provider,connectionId:id,externalAccountId:'ext'};
  const encrypted=await encryptRefreshToken(keys,'v1',binding,'refresh');
  sqlite.prepare("INSERT INTO orna_storage_connections(connection_id,user_id,provider,external_account_id,display_identity,status,encrypted_refresh_token,updated_at) VALUES (?,?,?,?,?,'connected',?,?)").run(id,'a',provider,'ext','reader@test',encrypted,now);
  const db={prepare(sql){return {bind(...args){const run=()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}});return {first:async()=>sqlite.prepare(sql).get(...args)??null,run:async()=>run(),execute:run};}};},async batch(stmts){sqlite.exec('BEGIN');try{const r=stmts.map(s=>s.execute());sqlite.exec('COMMIT');return r;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
  const row=()=>sqlite.prepare('SELECT * FROM orna_storage_connections WHERE connection_id=?').get(id);
  return {sqlite,db,row,binding};
}
const token=(extra={})=>Response.json({access_token:'access',token_type:'Bearer',expires_in:3600,...extra});
test('refresh serializes across requests, rotates credentials and fences stale results',async()=>{
  const {sqlite,db,row,binding}=await setup();
  try{
    let release,started;
    const entered=new Promise(r=>{started=r;});
    const gate=new Promise(r=>{release=r;});
    const fetcher=async(url,options)=>{assert.equal(url,'https://oauth2.googleapis.com/token');assert.equal(options.body.get('refresh_token'),'refresh');assert.equal(options.redirect,'error');started();await gate;return token({refresh_token:'rotated'});};
    const pending=refreshStorageAccess(db,env,ring,'a',id,fetcher,clock);
    await entered;
    await assert.rejects(refreshStorageAccess(db,env,ring,'a',id,fetcher,clock),/storage_connection_busy/);
    await assert.rejects(revokeStorageAccess(db,env,ring,session,'google_drive',id,1,fetcher,clock),/storage_connection_busy/);
    release();
    const result=await pending;
    assert.equal(result.accessToken,'access');
    assert.equal(await storageAccessCurrent(db,'a',id,result.version),true);
    assert.equal(await decryptRefreshToken(keys,binding,row().encrypted_refresh_token),'rotated');
    assert.equal(row().operation_id,null);
    await assert.rejects(refreshStorageAccess(db,env,ring,'b',id,fetcher,clock),/storage_connection_invalid/);
    await assert.rejects(refreshStorageAccess(db,env,ring,'a',id,async()=>{
      sqlite.prepare("UPDATE orna_storage_connections SET version=version+1 WHERE connection_id=?").run(id);
      return token();
    },clock),/storage_connection_changed/);
  }finally{sqlite.close();}
});
test('invalid grant disconnects but transient provider errors retain authorization',async()=>{
  const {sqlite,db,row}=await setup();
  try{
    const refresh=fetcher=>refreshStorageAccess(db,env,ring,'a',id,fetcher,clock);
    await assert.rejects(refresh(async()=>Response.json({error:'invalid_client'},{status:400})),/storage_provider_unavailable/);
    assert.equal(row().status,'connected');
    await assert.rejects(refresh(async()=>Response.json({error:'invalid_grant'},{status:503})),/storage_provider_unavailable/);
    assert.equal(row().status,'connected');
    await assert.rejects(refresh(async()=>Response.json({error:'invalid_grant'},{status:400})),/storage_authorization_required/);
    assert.equal(row().status,'disconnected');
    assert.equal(row().encrypted_refresh_token,null);
    assert.equal(await storageAccessCurrent(db,'a',id,1),false);
  }finally{sqlite.close();}
});
test('revoke uses provider-specific endpoints, stale version fails, no file deletion or silent failure',async()=>{
  for(const provider of ['google_drive','dropbox']){
    const {sqlite,db,row}=await setup(provider);
    try{
      const calls=[];
      const fetcher=async(url,o)=>{calls.push([url,o]);return url.endsWith('/token')?token():new Response(null,{status:200});};
      const revoke=(version,fetchImpl=fetcher)=>revokeStorageAccess(db,env,ring,session,provider,id,version,fetchImpl,clock);
      await assert.rejects(revoke(99),/storage_connection_changed/);
      assert.equal(calls.length,0);
      await assert.rejects(revoke(1,async()=>new Response(null,{status:503})),/storage_provider_unavailable/);
      assert.equal(row().status,'connected');
      assert.equal(await revoke(1),true);
      assert.equal(row().status,'disconnected');
      assert.equal(row().encrypted_refresh_token,null);
      assert.equal(await storageAccessCurrent(db,'a',id,1),false);
      if(provider==='google_drive'){
        assert.equal(calls.length,1);assert.equal(calls[0][0],'https://oauth2.googleapis.com/revoke');assert.equal(calls[0][1].body.get('token'),'refresh');
      }else{
        assert.equal(calls.length,2);assert.equal(calls[1][0],'https://api.dropboxapi.com/2/auth/token/revoke');assert.equal(new Headers(calls[1][1].headers).get('authorization'),'Bearer access');
      }
    }finally{sqlite.close();}
  }
});
test('remote operations fence reconnect and reject an external identity already active for another owner',async()=>{
  const {sqlite,db}=await setup();
  try{
    const state=new URL(await beginStorageAuthorization(db,env,session,'google_drive',now)).searchParams.get('state');
    const attempt=await consumeStorageAuthorization(db,session,'google_drive',state,now);
    const identity={externalAccountId:'ext',displayIdentity:'reader@test',refreshToken:'new'};
    // An active operation blocks publishing any new grant for this provider.
    await refreshStorageAccess(db,env,ring,'a',id,async()=>{
      assert.equal(await saveStorageConnection(db,keys,'v1',session,attempt,identity,now),false);
      return token();
    },clock);
    sqlite.prepare("INSERT INTO session(id,userId,token,expiresAt,createdAt,updatedAt) VALUES ('sb','b','sb',?,?,?)").run(now+3600000,now,now);
    const b={user:{id:'b',emailVerified:true},session:{id:'sb'}};
    const s=new URL(await beginStorageAuthorization(db,env,b,'google_drive',now)).searchParams.get('state');
    const a=await consumeStorageAuthorization(db,b,'google_drive',s,now);
    assert.equal(await saveStorageConnection(db,keys,'v1',b,a,identity,now),false);
  }finally{sqlite.close();}
});
