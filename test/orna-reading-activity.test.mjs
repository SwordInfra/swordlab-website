import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {readingActivityRequest} from '../src/products/orna/reading-activity.mjs';

const now=Date.UTC(2026,11,19),date='2026-12-19';
async function fixture(){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 db.exec(await readFile(new URL('../migrations/auth/0001_auth.sql',import.meta.url),'utf8'));
 db.exec(`CREATE TABLE orna_settings(user_id TEXT PRIMARY KEY,sync_mode TEXT,updated_at INTEGER);
 CREATE TABLE orna_subscriptions(user_id TEXT, status TEXT, period_start_at INTEGER,period_end_at INTEGER);
 CREATE TABLE orna_trials(user_id TEXT,started_at INTEGER,ends_at INTEGER);
 CREATE TABLE orna_admin_grants(user_id TEXT,started_at INTEGER,ends_at INTEGER);
 CREATE TABLE orna_cloud_reset(user_id TEXT PRIMARY KEY,reset_version INTEGER,clearing INTEGER);
 CREATE TABLE orna_export_state(user_id TEXT PRIMARY KEY,revision INTEGER);`);
 db.exec(await readFile(new URL('../migrations/auth/0050_orna_reading_activity.sql',import.meta.url),'utf8'));
 db.exec(await readFile(new URL('../migrations/auth/0052_orna_account_reading_reset.sql',import.meta.url),'utf8'));
 for(const id of ['a','b','free']){
  db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,1,1)').run(id,id,id+'@test.invalid');
  db.prepare("INSERT INTO orna_settings VALUES (?,'orna_cloud',1)").run(id);
  if(id!=='free')db.prepare("INSERT INTO orna_subscriptions VALUES (?,'active',?,?)").run(id,now-1,now+1);
 }
 const adapter={prepare(sql){return {bind(...args){return {sql,args,async first(){return db.prepare(sql).get(...args)||null;}};}};},async batch(stmts){db.exec('BEGIN');try{const rows=stmts.map(({sql,args})=>{const stmt=db.prepare(sql);return {results:stmt.all(...args)};});db.exec('COMMIT');return rows;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const call=(body,id='a',resetVersion=0)=>readingActivityRequest(adapter,id,body,{resetVersion});
 const push=(deltas,mutation_id=crypto.randomUUID(),reset_version=0)=>({date,mutation_id,reset_version,deltas});
 const value=async(body,id)=>{const res=await call(body,id);assert.equal(res.status,200,await res.clone().text());return res.json();};
 return {db,call,push,value};
}
test('account-level daily batches, ISO/calendar/lifetime summaries, exact once, late and concurrent contributions',async()=>{
 const {db,call,push,value}=await fixture();try{
  const first=push([{date:'2026-12-18',seconds:40},{date,seconds:20}]);
  const r=await value(first);
  const row=(r,period)=>r.summaries.find(x=>x.period===period);
  assert.equal(r.ack,first.mutation_id);
  assert.deepEqual(row(r,'ALL'),{period:'ALL',read_seconds:60,active_days:2});
  assert.deepEqual(await value(first),r);
  const [a,b]=await Promise.all([value(push([{date,seconds:30}])),value(push([{date,seconds:50},{date:'2021-01-01',seconds:10}]))]);
  const last=await value({date});
  assert.deepEqual(row(last,'ALL'),{period:'ALL',read_seconds:150,active_days:3});
  assert.deepEqual(row(last,'2026-12'),{period:'2026-12',read_seconds:140,active_days:2});
  assert.deepEqual(row(last,date),{period:date,read_seconds:100,active_days:1});
  assert.deepEqual(row(await value({date:'2021-01-01'}),'2020-W53'),{period:'2020-W53',read_seconds:10,active_days:1});
  assert.deepEqual((await value({date},'b')).summaries,[]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orna_reading_activity_receipt').get().n,3);
  assert.equal(db.prepare('SELECT revision FROM orna_export_state WHERE user_id=?').get('a').revision,3);
  db.prepare("UPDATE orna_settings SET sync_mode='off' WHERE user_id='a'").run();
  assert.deepEqual(await value(first),await value({...first}));
  assert.deepEqual(row(await value({date}),'ALL'),row(last,'ALL'));
  db.prepare("DELETE FROM orna_reading_summary WHERE user_id='a'").run();
  db.prepare("DELETE FROM orna_reading_activity_receipt WHERE user_id='a'").run();
  db.prepare("INSERT INTO orna_cloud_reset(user_id,reset_version,clearing) VALUES ('a',1,0)").run();
  assert.equal((await call(first)).status,409);
  assert.equal((await (await call(first)).json()).error,'activity_reset');
  assert.equal((await value({date})).reset_version,1);
  assert.deepEqual((await value(push([{date,seconds:10}],crypto.randomUUID(),1))).summaries.find(x=>x.period==='ALL'),{period:'ALL',read_seconds:10,active_days:1});
  db.prepare("DELETE FROM user WHERE id='a'").run();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orna_reading_summary').get().n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orna_reading_activity_receipt').get().n,0);
 }finally{db.close();}
});
test('malformed or duplicate days and unauthorized dimensions never mutate the account',async()=>{
 const {db,call,push}=await fixture();try{
  for(const body of [{date:'2026-02-30'},push([{date,seconds:0}]),push([{date,seconds:1.2}]),{...push([{date,seconds:1}]),mutation_id:[crypto.randomUUID()]},push([{date,seconds:2,record_id:'private'}]),push([{date,seconds:1},{date,seconds:1}]),{...push([{date,seconds:2}]),device_id:'device'},push(Array.from({length:32},()=>({date,seconds:1})))])
   assert.equal((await call(body)).status,400,JSON.stringify(body));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orna_reading_summary').get().n,0);
 }finally{db.close();}
});

test('every authenticated account can sync without settings, subscription or Cloud Sync; clear fences all accounts',async()=>{
 const {db,call,push,value}=await fixture();try{
  db.prepare("DELETE FROM orna_settings WHERE user_id='free'").run();
  const first=push([{date,seconds:20}]);
  assert.deepEqual((await value(first,'free')).summaries.find(x=>x.period==='ALL'),{period:'ALL',read_seconds:20,active_days:1});
  assert.deepEqual(await value(first,'free'),await value(first,'free'));
  db.prepare("INSERT INTO orna_settings VALUES ('free','off',1)").run();
  const second=push([{date,seconds:10}]);
  assert.equal((await value(second,'free')).summaries.find(x=>x.period==='ALL').read_seconds,30);
  db.prepare("INSERT INTO orna_cloud_reset(user_id,reset_version,clearing) VALUES ('free',1,1)").run();
  assert.equal((await call({date},'free')).status,409);
  assert.equal((await call(push([{date,seconds:30}],crypto.randomUUID(),1),'free')).status,409);
  assert.equal(db.prepare("SELECT read_seconds FROM orna_reading_summary WHERE user_id='free' AND period='ALL'").get().read_seconds,30);
  db.prepare("DELETE FROM orna_reading_summary WHERE user_id='free'").run();
  db.prepare("DELETE FROM orna_reading_activity_receipt WHERE user_id='free'").run();
  db.prepare("UPDATE orna_cloud_reset SET clearing=0 WHERE user_id='free'").run();
  assert.equal((await call(first,'free')).status,409);
  assert.deepEqual((await value({date},'free')).summaries,[]);
  assert.equal((await value(push([{date,seconds:5}],crypto.randomUUID(),1),'free')).summaries.find(x=>x.period==='ALL').read_seconds,5);
 }finally{db.close();}
});

test('snapshot includes the previous year portion of the latest 30 days without older or monthly rows',async()=>{
 const {db,push,value}=await fixture();try{
  await value(push([{date:'2026-12-01',seconds:10},{date:'2026-12-07',seconds:20},{date:'2026-12-31',seconds:30},{date:'2027-01-05',seconds:40}]));
  const snapshot=await value({date:'2027-01-05'});
  const days=snapshot.summaries.filter(row=>row.period.length===10);
  assert.deepEqual(days.map(row=>row.period),['2026-12-07','2026-12-31','2027-01-05']);
  assert.equal(snapshot.summaries.some(row=>row.period==='2026-12'),false);
 }finally{db.close();}
});

test('a delayed activity request cannot use a fresh body version with a stale account reset header',async()=>{
 const {db,call,push}=await fixture();try{
  db.prepare("INSERT INTO orna_cloud_reset VALUES ('a',3,0,?)").run(now);
  const body=push([{date,seconds:20}],crypto.randomUUID(),3);
  assert.equal((await (await call(body,'a',2)).json()).error,'reading_reset_required');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orna_reading_activity_receipt').get().n,0);
  assert.equal((await call(body,'a',3)).status,200);
 }finally{db.close();}
});
