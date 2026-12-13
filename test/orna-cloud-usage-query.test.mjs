import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {getBillingUsage,getCloudUsage} from '../src/products/orna/live-billing-ui.mjs';
import {getEntitlements} from '../src/products/orna/billing.mjs';
import {cloudAccess} from '../src/products/orna/cloud-retention.mjs';
const now=1800000000000,day=86400000;
function fixture(){
 const sql=new DatabaseSync(':memory:');
 sql.exec(`CREATE TABLE user(id TEXT PRIMARY KEY);
 CREATE TABLE orna_subscriptions(user_id TEXT PRIMARY KEY,plan TEXT,status TEXT,period_start_at INTEGER,period_end_at INTEGER,cancel_at_period_end INTEGER,updated_at INTEGER,pending_downgrade_at INTEGER);
 CREATE TABLE orna_trials(user_id TEXT PRIMARY KEY,started_at INTEGER,ends_at INTEGER);
 CREATE TABLE orna_admin_grants(user_id TEXT PRIMARY KEY,plan TEXT,started_at INTEGER,ends_at INTEGER);
 CREATE TABLE orna_pdf_storage(user_id TEXT,record_key TEXT,size_bytes INTEGER,PRIMARY KEY(user_id,record_key));
 CREATE TABLE orna_library(user_id TEXT,key TEXT,payload TEXT,PRIMARY KEY(user_id,key));
 CREATE TABLE orna_device_session(user_id TEXT,lease_expires_at INTEGER);
 INSERT INTO user VALUES ('a'),('b');
 INSERT INTO orna_pdf_storage VALUES ('a','pdf',123),('b','pdf',999);
 INSERT INTO orna_library VALUES ('a','record','{"kind":"record"}'),('a','category','{"kind":"category"}'),('b','record','{"kind":"record"}');
 INSERT INTO orna_device_session VALUES ('a',1800000001000),('b',1800000001000);`);
 const calls=[];
 const db={prepare(query){return {query,bind(...args){return {query,first:async()=>{calls.push([query]);return sql.prepare(query).get(...args)??null;},all:async()=>({results:sql.prepare(query).all(...args)}),args};}};},
 async batch(stmts){calls.push(stmts.map(s=>s.query));return stmts.map(s=>({results:sql.prepare(s.query).all(...s.args)}));}};
 return {sql,db,calls};
}
test('cloud usage uses one D1 batch with no device count or repeated entitlement reads',async()=>{
 const {sql,db,calls}=fixture();
 try{
  const usage=await getCloudUsage(db,'a',now);
  assert.equal(usage.storage_bytes,123);assert.equal(usage.synced_records,1);
  assert.equal(usage.retention.state,'retained');
  assert.equal(calls.length,1);
  assert.equal(calls[0].length,4);
  assert.doesNotMatch(calls[0].join('\n'),/orna_device_session|WITH grants/);
  assert.equal((await getBillingUsage(db,'a',now)).devices,1);
 }finally{sql.close();}
});
test('same snapshot preserves entitlement precedence and grant history at time boundaries',async()=>{
 const {sql,db}=fixture();
 try{
  sql.exec("DELETE FROM orna_pdf_storage WHERE user_id='a';DELETE FROM orna_library WHERE user_id='a'");
  const sub=sql.prepare("INSERT INTO orna_subscriptions VALUES ('a',?,?,?,?,0,?,?)");
  const trial=sql.prepare("INSERT INTO orna_trials VALUES ('a',?,?)");
  const grant=sql.prepare("INSERT INTO orna_admin_grants VALUES ('a',?,?,?)");
  for(const scenario of [
   {},
   {s:['plus','active',now-1,now+day,null]},
   {s:['plus','active',now-1,now+day,now+1000],t:[now-day,now+6*day]},
   {s:['plus','active',now-1,now+day,null],t:[now-day,now+6*day]},
   {s:['pro','past_due',now-day,now+day,null]},
   {s:['pro','canceled',now-day,now,null],g:['plus',now,now+day]},
   {t:[now-7*day,now]},
   {t:[now+1,now+1+7*day]},
   {g:['pro',now-day,now]},
   {g:['pro',now+1,now+day]},
   {s:['plus','active',now-day,now+day,null],g:['pro',now-1,now+day]}
  ]){
   sql.exec('DELETE FROM orna_subscriptions;DELETE FROM orna_trials;DELETE FROM orna_admin_grants;');
   if(scenario.s){const [plan,status,start,end,pending]=scenario.s;sub.run(plan,status,start,end,now,pending);}
   if(scenario.t)trial.run(...scenario.t);
   if(scenario.g)grant.run(...scenario.g);
   const view=await getEntitlements(db,'a',now),access=await cloudAccess(db,'a',now);
   const usage=await getCloudUsage(db,'a',now);
   assert.equal(usage.effective_plan,view.effective_plan,JSON.stringify(scenario));
   assert.deepEqual(usage.capabilities,view.entitlements.capabilities);
   assert.deepEqual(usage.limits,view.entitlements.limits);
   assert.equal(usage.retention.state,access.state,JSON.stringify(scenario));
  }
  await assert.rejects(getCloudUsage(db,'missing',now),/billing_usage_unavailable/);
 }finally{sql.close();}
});
