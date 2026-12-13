import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {preparePdfProviderSelection,providerSelectionFence} from '../src/products/orna/pdf-provider-selection.mjs';
const id='a'.repeat(43);
const registry=[{provider:'orna_cloud',available:true},{provider:'google_drive',available:true},{provider:'dropbox',available:false}];
const env={ORNA_GOOGLE_DRIVE_CLIENT_ID:'g',ORNA_GOOGLE_DRIVE_CLIENT_SECRET:'s',ORNA_STORAGE_KEY_VERSION:'v1',ORNA_STORAGE_KEYRING:JSON.stringify({v1:Buffer.alloc(32,7).toString('base64url')})};
const db={prepare(){return {bind(){return {first:async()=>({connection_id:id})};}};}};
const refresh=async()=>({provider:'google_drive',version:4});
const select=(provider,plan='pro',extra={})=>preparePdfProviderSelection(db,env,'owner',provider,plan,{registry,refresh,...extra});
test('provider selection requires implemented backend, Pro, configuration and verified active grant',async()=>{
 assert.deepEqual(await select('orna_cloud','plus'),{});
 await assert.rejects(select('dropbox'),/pdf_provider_unavailable/);
 await assert.rejects(select('google_drive','plus'),/pdf_storage_not_entitled/);
 await assert.rejects(select('google_drive','pro',{find:async()=>null}),/pdf_provider_authorization_required/);
 await assert.rejects(select('google_drive','pro',{refresh:async()=>{throw Error('storage_authorization_required');}}),/pdf_provider_authorization_required/);
 await assert.rejects(select('google_drive','pro',{refresh:async()=>{throw Error('storage_provider_unavailable');}}),/pdf_provider_unavailable/);
 await assert.rejects(select('google_drive','pro',{refresh:async()=>{throw Error('storage_connection_busy');}}),/pdf_provider_busy/);
 assert.deepEqual(await select('google_drive'),{provider:'google_drive',connectionId:id,version:4});
 await assert.rejects(preparePdfProviderSelection(db,{},'owner','google_drive','pro',{registry,refresh}),/pdf_provider_unavailable/);
});
test('transaction fence rejects stale version, wrong owner/provider, revocation and in-flight operation',()=>{
 const sqlite=new DatabaseSync(':memory:');
 try{
  sqlite.exec("CREATE TABLE orna_storage_connections(user_id TEXT,provider TEXT,connection_id TEXT,status TEXT,version INTEGER,operation_until INTEGER);");
  sqlite.prepare("INSERT INTO orna_storage_connections VALUES ('owner','google_drive',?,'connected',4,NULL)").run(id);
  const proof={provider:'google_drive',connectionId:id,version:4};
  const evaluate=(user='owner',p='google_drive',grant=proof)=>{const gate=providerSelectionFence(user,p,grant,100);return sqlite.prepare('SELECT ('+gate.sql+') AS allowed').get(...gate.args).allowed;};
  assert.equal(evaluate(),1);
  assert.equal(evaluate('other'),0);
  assert.equal(evaluate('owner','dropbox'),0);
  sqlite.exec("UPDATE orna_storage_connections SET version=5");assert.equal(evaluate(),0);
  sqlite.exec("UPDATE orna_storage_connections SET version=4,operation_until=101");assert.equal(evaluate(),0);
  sqlite.exec("UPDATE orna_storage_connections SET operation_until=NULL,status='disconnected'");assert.equal(evaluate(),0);
  assert.equal(evaluate('owner','orna_cloud',null),1);
 }finally{sqlite.close();}
});
