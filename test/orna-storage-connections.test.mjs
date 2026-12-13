import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {beginStorageAuthorization,consumeStorageAuthorization,saveStorageConnection,listStorageConnections,disconnectStorageConnection,exchangeStorageCode,completeStorageAuthorization} from '../src/products/orna/storage-connections.mjs';
import {decryptRefreshToken} from '../src/products/orna/storage-oauth.mjs';

const now=1700000000000;
const env={ORNA_GOOGLE_DRIVE_CLIENT_ID:'g',ORNA_GOOGLE_DRIVE_CLIENT_SECRET:'gs',ORNA_DROPBOX_CLIENT_ID:'d',ORNA_DROPBOX_CLIENT_SECRET:'ds'};
const keys={v1:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')};
const session=(id='a',sid='sa')=>({user:{id,emailVerified:true},session:{id:sid}});
const identity=(id='external-a')=>({externalAccountId:id,displayIdentity:'reader@example.test',refreshToken:'secret-refresh'});
async function setup(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON;');
  sqlite.exec(await readFile(new URL('../migrations/auth/0001_auth.sql',import.meta.url),'utf8'));
  for(const u of ['a','b'])sqlite.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').run(u,u,u+'@example.test',now,now);
  for(const [sid,u] of [['sa','a'],['sa2','a'],['sb','b']])sqlite.prepare('INSERT INTO session(id,userId,token,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').run(sid,u,sid,new Date(now+3600000).toISOString(),now,now);
  for(const file of ['0046_orna_storage_connections','0047_orna_storage_operation_lease'])sqlite.exec(await readFile(new URL('../migrations/auth/'+file+'.sql',import.meta.url),'utf8'));
  const db={prepare(sql){return {bind(...args){const run=()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}});return {first:async()=>sqlite.prepare(sql).get(...args)??null,all:async()=>({results:sqlite.prepare(sql).all(...args)}),run:async()=>run(),execute:run};}};},async batch(stmts){sqlite.exec('BEGIN');try{const results=stmts.map(s=>s.execute());sqlite.exec('COMMIT');return results;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
  return {sqlite,db};
}
const begin=async(db,s=session(),provider='google_drive',time=now)=>new URL(await beginStorageAuthorization(db,env,s,provider,time)).searchParams.get('state');
test('state is hashed, session/provider-bound, expiring and atomically single-use',async()=>{
  const {sqlite,db}=await setup();
  try{
    const state=await begin(db);
    const stored=sqlite.prepare('SELECT * FROM orna_storage_oauth_attempts').get();
    assert.notEqual(stored.state_hash,state);
    assert.equal(await consumeStorageAuthorization(db,session('a','sa2'),'google_drive',state,now),null);
    assert.equal(await consumeStorageAuthorization(db,session('b','sb'),'google_drive',state,now),null);
    assert.equal(await consumeStorageAuthorization(db,session(),'dropbox',state,now),null);
    const pair=await Promise.all([consumeStorageAuthorization(db,session(),'google_drive',state,now),consumeStorageAuthorization(db,session(),'google_drive',state,now)]);
    assert.equal(pair.filter(Boolean).length,1);
    assert.equal(pair.find(Boolean).verifier,stored.verifier);
    assert.equal(await consumeStorageAuthorization(db,session(),'google_drive',state,now),null);
    const fresh=await begin(db);
    assert.equal(await consumeStorageAuthorization(db,session(),'google_drive',fresh,now+600001),null);
    const replaced=await begin(db);
    const latest=await begin(db);
    assert.equal(await consumeStorageAuthorization(db,session(),'google_drive',replaced,now),null);
    assert.ok(await consumeStorageAuthorization(db,session(),'google_drive',latest,now));
    sqlite.prepare('DELETE FROM session WHERE id=?').run('sa');
    assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM orna_storage_oauth_attempts').get().n,0);
  }finally{sqlite.close();}
});
test('verified connection publish is fenced; same-account reconnect preserves identity; no token in list',async()=>{
  const {sqlite,db}=await setup();
  try{
    const authorize=async()=>consumeStorageAuthorization(db,session(),'google_drive',await begin(db),now);
    const old=await authorize();
    const newer=await authorize();
    assert.equal(await saveStorageConnection(db,keys,'v1',session(),old,identity(),now),false);
    assert.equal(await saveStorageConnection(db,keys,'v1',session('a','sa2'),newer,identity(),now),false);
    assert.equal(await saveStorageConnection(db,keys,'v1',session(),newer,identity(),now),true);
    assert.equal(await saveStorageConnection(db,keys,'v1',session(),newer,identity(),now),false);
    const [first]=await listStorageConnections(db,'a');
    assert.equal(first.status,'connected');
    assert.equal(first.display_identity,'reader@example.test');
    assert.ok(!JSON.stringify(first).includes('secret-refresh'));
    assert.ok(!Object.hasOwn(first,'encrypted_refresh_token'));
    assert.deepEqual(await listStorageConnections(db,'b'),[]);
    const row=sqlite.prepare('SELECT * FROM orna_storage_connections').get();
    assert.equal(await decryptRefreshToken(keys,{userId:'a',provider:'google_drive',connectionId:row.connection_id,externalAccountId:'external-a'},row.encrypted_refresh_token),'secret-refresh');
    assert.equal(await saveStorageConnection(db,keys,'v1',session(),await authorize(),identity('different'),now),false,'disconnect before connecting a different account');
    assert.equal(await disconnectStorageConnection(db,'b','google_drive',first.connection_id,now),false);
    assert.equal(await disconnectStorageConnection(db,'a','google_drive',first.connection_id,now+1),true);
    assert.equal(sqlite.prepare('SELECT encrypted_refresh_token FROM orna_storage_connections').get().encrypted_refresh_token,null);
    assert.equal(await saveStorageConnection(db,keys,'v1',session(),await authorize(),identity(),now+2),true);
    assert.equal((await listStorageConnections(db,'a'))[0].connection_id,first.connection_id);
    const pending=await authorize();
    await disconnectStorageConnection(db,'a','google_drive',first.connection_id,now+3);
    assert.equal(await saveStorageConnection(db,keys,'v1',session(),pending,identity(),now+3),false);
    assert.equal(await saveStorageConnection(db,keys,'v1',session(),await authorize(),identity('different'),now+4),true);
    assert.notEqual((await listStorageConnections(db,'a')).find(x=>x.status==='connected').connection_id,first.connection_id);
    const expiredSession=await authorize();
    sqlite.prepare('DELETE FROM session WHERE id=?').run('sa');
    assert.equal(await saveStorageConnection(db,keys,'v1',session(),expiredSession,identity('different'),now+5),false);
    sqlite.prepare('DELETE FROM user WHERE id=?').run('a');
    assert.deepEqual(await listStorageConnections(db,'a'),[]);
  }finally{sqlite.close();}
});
test('provider exchange uses verified provider account and required scope, never redirects or leaks credentials',async()=>{
  for(const provider of ['google_drive','dropbox']){
    const calls=[];
    const google=provider==='google_drive',scope=google?'https://www.googleapis.com/auth/drive.file':'account_info.read files.content.read files.content.write files.metadata.read';
    const fetcher=async(url,opts)=>{
      calls.push([String(url),opts]);
      return calls.length===1?Response.json({access_token:'access',refresh_token:'refresh',token_type:'bearer',scope,...(!google?{account_id:'id-1'}:{})}):Response.json(google?{user:{permissionId:'id-1',emailAddress:'reader@example.test'}}:{account_id:'id-1',email:'reader@example.test'});
    };
    assert.deepEqual(await exchangeStorageCode(env,provider,'code','a'.repeat(43),fetcher),{externalAccountId:'id-1',displayIdentity:'reader@example.test',refreshToken:'refresh'});
    assert.equal(calls.length,2);
    assert.equal(calls[0][0],google?'https://oauth2.googleapis.com/token':'https://api.dropboxapi.com/oauth2/token');
    assert.equal(calls[0][1].body.get('code_verifier'),'a'.repeat(43));
    assert.equal(calls[0][1].body.get('redirect_uri'),'https://swordlab.dev/api/products/orna/storage-auth/v1/callback/'+provider);
    assert.ok(calls.every(([,o])=>o.redirect==='error'));
    assert.equal(new Headers(calls[1][1].headers).get('authorization'),'Bearer access');
    await assert.rejects(exchangeStorageCode(env,provider,'code','a'.repeat(43),async()=>Response.json({access_token:'access',refresh_token:'refresh',token_type:'bearer',scope:'missing'})),/storage_oauth_scope_invalid/);
    await assert.rejects(exchangeStorageCode(env,provider,'code','a'.repeat(43),async()=>Response.json({error:'private-error'}, {status:400})),/storage_oauth_exchange_failed/);
    await assert.rejects(exchangeStorageCode(env,provider,'code','a'.repeat(43),async()=>Response.json({access_token:'access',token_type:'bearer',scope})),/storage_oauth_exchange_failed/);
  }
});

test('D1 migration and callback publication work against real Miniflare D1',async()=>{
  const {Miniflare,convertV4MiniflareOptions}=await import('miniflare');
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'storage-auth'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB');
    for(const file of ['0001_auth.sql','0046_orna_storage_connections.sql','0047_orna_storage_operation_lease.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind('a','A','a@example.test',now,now).run();
    await db.prepare('INSERT INTO session(id,userId,token,expiresAt,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').bind('sa','a','token',now+3600000,now,now).run();
    const state=await begin(db);
    const pair=await Promise.all([consumeStorageAuthorization(db,session(),'google_drive',state,now),consumeStorageAuthorization(db,session(),'google_drive',state,now)]);
    assert.equal(pair.filter(Boolean).length,1);
    const saved=await Promise.all(pair.filter(Boolean).flatMap(attempt=>[saveStorageConnection(db,keys,'v1',session(),attempt,identity(),now),saveStorageConnection(db,keys,'v1',session(),attempt,identity(),now)]));
    assert.equal(saved.filter(Boolean).length,1);
    const [connection]=await listStorageConnections(db,'a');
    assert.equal(connection.status,'connected');
    assert.equal(await disconnectStorageConnection(db,'a','google_drive',connection.connection_id,now+1),true);
    assert.equal((await listStorageConnections(db,'a'))[0].status,'disconnected');
    assert.equal((await db.prepare('SELECT encrypted_refresh_token FROM orna_storage_connections').first()).encrypted_refresh_token,null);
  }finally{await mf.dispose();}
});

test('callback orchestration validates session before exchange and prevents replay or late publication',async()=>{
  const {sqlite,db}=await setup();
  try{
    let calls=0;
    const state=await begin(db);
    const fetcher=async()=>{
      calls++;
      return calls===1?Response.json({access_token:'access',refresh_token:'refresh',token_type:'bearer',scope:'https://www.googleapis.com/auth/drive.file'}):Response.json({user:{permissionId:'verified-id',emailAddress:'reader@example.test'}});
    };
    const complete=(s,st,fetchImpl=fetcher,clock=()=>now)=>completeStorageAuthorization(db,env,keys,'v1',s,'google_drive',st,'code',fetchImpl,clock);
    assert.equal(await complete(session('a','sa2'),state),false);
    assert.equal(calls,0);
    assert.equal(await complete(session(),state),true);
    assert.equal(calls,2);
    assert.equal(await complete(session(),state),false);
    assert.equal(calls,2);
    const failed=await begin(db);
    await assert.rejects(complete(session(),failed,async()=>Response.json({error:'private'}, {status:400})),/storage_oauth_exchange_failed/);
    assert.equal(await complete(session(),failed),false);
    const pending=await begin(db);
    calls=0;
    const late=async(...args)=>{
      const response=await fetcher(...args);
      if(calls===2)await begin(db,session(),'google_drive',now+1);
      return response;
    };
    assert.equal(await complete(session(),pending,late),false);
    assert.equal((await listStorageConnections(db,'a'))[0].version,1);
  }finally{sqlite.close();}
});
