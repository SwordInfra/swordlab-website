import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {getReaderPreference,setReaderPreference,readerEntitledUntil,validReaderPreference} from '../src/products/orna/reader-preference.mjs';

const now=1700000000000;
function setup(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE user(id TEXT PRIMARY KEY);
    INSERT INTO user VALUES ('a'),('b');
    CREATE TABLE orna_subscriptions(user_id TEXT,plan TEXT,status TEXT,period_start_at INTEGER,period_end_at INTEGER,pending_downgrade_at INTEGER);
    CREATE TABLE orna_trials(user_id TEXT,started_at INTEGER,ends_at INTEGER);
    CREATE TABLE orna_admin_grants(user_id TEXT,plan TEXT,started_at INTEGER,ends_at INTEGER);
    CREATE TABLE orna_settings(user_id TEXT PRIMARY KEY,sync_mode TEXT);
    INSERT INTO orna_settings VALUES ('a','off');`);
  const db={prepare(sql){return {bind(...args){return {first:async()=>sqlite.prepare(sql).get(...args),run:async()=>({meta:{changes:sqlite.prepare(sql).run(...args).changes}})};}};}};
  return {sqlite,db};
}
test('reader preference has an independent version; only paid users may write, even with cloud sync off',async()=>{
  const {sqlite,db}=setup();
  try{
    sqlite.exec(await readFile(new URL('../migrations/auth/0043_orna_reader_preference.sql',import.meta.url),'utf8'));
    assert.deepEqual(await getReaderPreference(db,'a'),{reader_enabled:false,reader_preference_updated_at:null});
    assert.equal(await setReaderPreference(db,'a',{reader_enabled:true,expected_reader_updated_at:null},now),false);
    sqlite.prepare("INSERT INTO orna_subscriptions VALUES ('a','plus','active',?,?,NULL)").run(now-1,now+1000);
    assert.equal(await setReaderPreference(db,'a',{reader_enabled:true,expected_reader_updated_at:null},now),true);
    assert.deepEqual(await getReaderPreference(db,'a'),{reader_enabled:true,reader_preference_updated_at:now});
    assert.equal(await setReaderPreference(db,'a',{reader_enabled:false,expected_reader_updated_at:null},now),false);
    assert.equal(await setReaderPreference(db,'a',{reader_enabled:false,expected_reader_updated_at:now},now+1001),false);
    assert.equal((await getReaderPreference(db,'a')).reader_enabled,true,'expiry preserves preference');
    assert.equal((await getReaderPreference(db,'b')).reader_enabled,false);
    sqlite.prepare("INSERT INTO orna_admin_grants VALUES ('a','pro',?,?)").run(now,now+2000);
    assert.equal(await setReaderPreference(db,'a',{reader_enabled:false,expected_reader_updated_at:now},now+1001),true);
    assert.equal(sqlite.prepare("SELECT sync_mode FROM orna_settings WHERE user_id='a'").get().sync_mode,'off');
  }finally{sqlite.close();}
});
test('reader eligibility is independent of cloud mode and ends with the last active paid entitlement',()=>{
  assert.equal(readerEntitledUntil({effective_plan:'free',trial:{status:'expired',ends_at:now}},now),null);
  assert.equal(readerEntitledUntil({effective_plan:'plus',subscription:{active:true,period_end_at:now+100},trial:{status:'active',ends_at:now+500}},now),now+500);
  assert.equal(readerEntitledUntil({effective_plan:'pro',admin_grant:{active:true,ends_at:now+1000}},now),now+1000);
});
test('reader mutation accepts only a boolean and separate optimistic version',()=>{
  assert.equal(validReaderPreference({reader_enabled:true,expected_reader_updated_at:null}),true);
  assert.equal(validReaderPreference({reader_enabled:false,expected_reader_updated_at:100}),true);
  for(const x of [{reader_enabled:true},{reader_enabled:1,expected_reader_updated_at:null},{reader_enabled:true,expected_reader_updated_at:0,user_id:'b'},{reader_enabled:true,expected_reader_updated_at:-1}])assert.equal(validReaderPreference(x),false);
});
