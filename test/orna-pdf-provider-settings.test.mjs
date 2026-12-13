import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {getSettings,validSettings,validVersionedSettings} from '../src/products/orna/settings.mjs';

const enabled={sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:true,expected_updated_at:10};
test('PDF provider is independent of reading sync and recognized providers require versioned settings',()=>{
  assert.equal(validSettings({...enabled,pdf_storage_provider:'orna_cloud'}),true);
  assert.equal(validVersionedSettings({...enabled,pdf_storage_provider:'orna_cloud'}),true);
  for(const provider of ['google_drive','dropbox'])assert.equal(validVersionedSettings({...enabled,pdf_storage_provider:provider}),true);
  for(const provider of ['evernote','off',null,'']) {
    assert.equal(validSettings({...enabled,pdf_storage_provider:provider}),false);
    assert.equal(validVersionedSettings({...enabled,pdf_storage_provider:provider}),false);
  }
  assert.equal(validSettings({sync_mode:'google_drive'}),false);
  assert.equal(validSettings({sync_mode:'orna_cloud',pdf_storage_provider:'orna_cloud'}),false,'explicit change requires CAS and flags');
  assert.equal(validSettings({...enabled,pdf_storage_provider:'orna_cloud',user_id:'b'}),false);
  assert.equal(validSettings({sync_mode:'off',confirm_disable:true,expected_updated_at:10,pdf_storage_provider:'orna_cloud'}),false);
});

test('additive migration preserves existing R2 locators and consent without copying files',async()=>{
  const sqlite=new DatabaseSync(':memory:');
  try{
    sqlite.exec(`CREATE TABLE orna_settings(user_id TEXT PRIMARY KEY,sync_mode TEXT,updated_at INTEGER,sync_local_pdfs INTEGER,store_online_pdfs INTEGER,online_pdf_preference TEXT);
      INSERT INTO orna_settings VALUES ('a','off',10,1,1,'cloud'),('b','orna_cloud',20,0,1,'source');
      CREATE TABLE orna_pdf_storage(user_id TEXT,record_key TEXT,object_key TEXT,filename TEXT,size_bytes INTEGER);
      INSERT INTO orna_pdf_storage VALUES ('a','record-a','r2-key','a.pdf',42),('b','record-b','r2-key-b','b.pdf',11);`);
    sqlite.exec(await readFile(new URL('../migrations/auth/0045_orna_pdf_provider_settings.sql',import.meta.url),'utf8'));
    const db={prepare(sql){return {bind(...args){return {first:async()=>sqlite.prepare(sql).get(...args)};}};}};
    const a=await getSettings(db,'a'),b=await getSettings(db,'b'),missing=await getSettings(db,'missing');
    assert.equal(a.sync_mode,'off');assert.equal(a.updated_at,10);assert.equal(a.sync_local_pdfs,true);assert.equal(a.store_online_pdfs,true);
    assert.equal(a.online_pdf_preference,'cloud');
    assert.equal(b.sync_mode,'orna_cloud');assert.equal(b.updated_at,20);
    for(const row of [a,b,missing]) {
      assert.equal(row.pdf_storage_provider,'orna_cloud');
      assert.deepEqual(row.providers.map(p=>p.mode),['off','orna_cloud']);
      assert.deepEqual(row.pdf_storage_providers.filter(p=>p.available).map(p=>p.provider),['orna_cloud']);
    }
    assert.deepEqual({...sqlite.prepare("SELECT * FROM orna_pdf_locations WHERE user_id='a'").get()},{user_id:'a',record_key:'record-a',provider:'orna_cloud',connection_id:null,object_id:'r2-key',filename:'a.pdf',size_bytes:42});
    sqlite.exec("UPDATE orna_settings SET pdf_storage_provider='dropbox' WHERE user_id='a'");
    assert.equal((await getSettings(db,'a')).pdf_storage_provider,'dropbox');
    assert.equal(sqlite.prepare("SELECT provider FROM orna_pdf_locations WHERE user_id='a'").get().provider,'orna_cloud');
    assert.throws(()=>sqlite.exec("UPDATE orna_settings SET pdf_storage_provider='evernote' WHERE user_id='a'"));
    sqlite.exec("DELETE FROM orna_pdf_storage WHERE user_id='a'");
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM orna_pdf_locations").get().n,1);
  }finally{sqlite.close();}
});
