import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {monitorLivePayments} from '../src/products/orna/payment-alerts.mjs';
const hour=3600000,now=Date.now();
const health={failed:false};
async function setup(){
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'alerts'},compatibilityDate:'2026-11-28'}));
 const db=await mf.getD1Database('AUTH_DB');
 for(const name of ['0001_auth','0013_orna_billing','0014_orna_payment_reconciliation','0022_orna_paddle_live_checkout','0023_orna_paddle_live_management','0027_orna_paddle_live_adjustments','0033_orna_payment_alerts']){
  const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(x=>x.trim()).filter(Boolean))await db.prepare(stmt).run();
 }
 const sent=[];
 const env={AUTH_DB:db,ORNA_PAYMENT_ALERT_EMAIL:'contact@swordlab.dev',EMAIL:{send:async mail=>{sent.push(mail);}}};
 return {mf,db,env,sent};
}
async function pending(db,id='evt_private',received=now-3*hour,attempts=1){
 await db.prepare('INSERT INTO orna_paddle_live_events(event_id,event_type,resource_id,received_at,retry_at,attempts) VALUES (?,?,?,?,?,?)').bind(id,'subscription.updated','sub_private',received,now,attempts).run();
}
test('healthy and recent retry stay silent; stale event sends aggregate only, cooldown persists and recovery rearms',async()=>{
 const {mf,db,env,sent}=await setup();try{
 await monitorLivePayments(env,health,now);assert.equal(sent.length,0);
 await pending(db,'evt_private',now-hour,1);
 await monitorLivePayments(env,health,now);assert.equal(sent.length,0);
 await monitorLivePayments(env,health,now+2*hour);assert.equal(sent.length,1);
 assert.equal(sent[0].to,'contact@swordlab.dev');assert.match(sent[0].text,/Webhook backlog: 1/);assert.doesNotMatch(JSON.stringify(sent[0]),/evt_private|sub_private/);
 await monitorLivePayments(env,health,now+3*hour);assert.equal(sent.length,1);
 await monitorLivePayments(env,health,now+26*hour);assert.equal(sent.length,2);
 await db.prepare('UPDATE orna_paddle_live_events SET processed_at=?').bind(now+26*hour).run();
 await monitorLivePayments(env,health,now+27*hour);
 await pending(db,'evt_new',now+25*hour,3);
 await monitorLivePayments(env,health,now+28*hour);assert.equal(sent.length,3);
 }finally{await mf.dispose();}
});
test('two consecutive scheduled failures alert, a successful cycle resets streak',async()=>{
 const {mf,env,sent}=await setup();try{
 await monitorLivePayments(env,{failed:true},now);
 await monitorLivePayments(env,health,now+hour);
 await monitorLivePayments(env,{failed:true},now+2*hour);assert.equal(sent.length,0);
 await monitorLivePayments(env,{failed:true},now+3*hour);assert.equal(sent.length,1);assert.match(sent[0].text,/Scheduled reconciliation/);
 }finally{await mf.dispose();}
});
test('overlapping runs share a durable lease; failed mail retries without recording success',async()=>{
 const {mf,db,env,sent}=await setup();try{
 await pending(db);
 await assert.rejects(monitorLivePayments({...env,EMAIL:{send:async()=>{throw Error('private provider error');}}},health,now),/payment_alert_delivery_failed/);
 await Promise.all([monitorLivePayments(env,health,now+hour),monitorLivePayments(env,health,now+hour)]);
 assert.equal(sent.length,1);
 }finally{await mf.dispose();}
});
test('unconfigured monitor does not access DB or send',async()=>{
 await monitorLivePayments({},health,now);
});
test('overdue reconciliation and financial review are alerted, Sandbox and canceled identities are ignored',async()=>{
 const {mf,db,env,sent}=await setup();try{
 for(const user of ['live','sandbox','canceled']){
   await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',now,now).run();
   await db.prepare('INSERT INTO orna_payment_identities(user_id,provider,customer_id,subscription_id,reconcile_after_at) VALUES (?,?,?,?,?)').bind(user,user==='sandbox'?'paddle_sandbox':'paddle_live','ctm_'+user,'sub_'+user,now-3*hour).run();
 }
 await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,updated_at) VALUES ('canceled','plus','canceled',?,?,?)").bind(now-2*hour,now-hour,now).run();
 await db.prepare("INSERT INTO orna_paddle_live_adjustments(adjustment_id,user_id,customer_id,subscription_id,transaction_id,action,adjustment_type,status,currency_code,subtotal_cents,tax_cents,total_cents,transaction_total_cents,provider_updated_at,observed_at,review_required) VALUES ('adj_private','live','ctm_live','sub_live','txn_private','refund','full','approved','USD',500,0,500,500,?,?,1)").bind(new Date(now).toISOString(),now).run();
 await monitorLivePayments(env,health,now);
 assert.equal(sent.length,1);
 assert.match(sent[0].text,/Subscription reconciliation overdue: 1\./);
 assert.match(sent[0].text,/Financial review signals: 1\./);
 assert.doesNotMatch(JSON.stringify(sent[0]),/adj_private|txn_private|ctm_live|sub_live/);
 await monitorLivePayments(env,health,now+hour);assert.equal(sent.length,1);
 }finally{await mf.dispose();}
});
