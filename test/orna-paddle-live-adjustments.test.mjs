import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {bindPaymentIdentity} from '../src/products/orna/payment-reconciliation.mjs';
import {getEntitlements} from '../src/products/orna/billing.mjs';
import {enqueueLiveEvent,processLiveEvents,scanLiveAdjustments} from '../src/products/orna/paddle-live-checkout.mjs';
const now=Date.now(),iso=new Date(now).toISOString(),config={ORNA_COMMERCIALIZATION_ENABLED:'false',PADDLE_LIVE_API_KEY:'pdl_live_apikey_fixture',PADDLE_LIVE_CLIENT_TOKEN:'live_fixture',PADDLE_LIVE_PLUS_PRICE_ID:'pri_live_plus',PADDLE_LIVE_PRO_PRICE_ID:'pri_live_pro',PADDLE_LIVE_WEBHOOK_SECRET:'fixture-live-signing-secret'};
async function setup(){
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'adjustments'},compatibilityDate:'2026-11-28'}));
 const db=await mf.getD1Database('AUTH_DB');
 for(const name of ['0001_auth','0013_orna_billing','0014_orna_payment_reconciliation','0021_orna_cloud_retention','0034_orna_cloud_datasets','0035_orna_retention_deadline','0022_orna_paddle_live_checkout','0023_orna_paddle_live_management','0024_orna_paddle_live_recovery','0025_orna_admin_grants','0026_orna_paddle_live_resume','0027_orna_paddle_live_adjustments']){
  const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(x=>x.trim()).filter(Boolean))await db.prepare(stmt).run();
 }
 for(const u of ['a','b'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(u,u,u+'@example.test',now,now).run();
 await bindPaymentIdentity(db,'a',{provider:'paddle_live',customer_id:'ctm_a',subscription_id:'sub_a'});
 await bindPaymentIdentity(db,'b',{provider:'paddle_live',customer_id:'ctm_b',subscription_id:'sub_b'});
 return {mf,db,env:{...config,AUTH_DB:db}};
}
const adj=(id='adj_a',patch={})=>({id,action:'refund',type:'partial',status:'pending_approval',transaction_id:'txn_a',customer_id:'ctm_a',subscription_id:'sub_a',currency_code:'USD',created_at:iso,updated_at:iso,totals:{total:'200',subtotal:'180',tax:'20',currency_code:'USD'},...patch});
const tx=(patch={})=>({id:'txn_a',status:'completed',customer_id:'ctm_a',subscription_id:'sub_a',collection_mode:'automatic',currency_code:'USD',items:[{price:{id:'pri_live_plus'},quantity:1}],details:{totals:{grand_total:'500'}},...patch});
const sub=(patch={})=>({id:'sub_a',customer_id:'ctm_a',status:'active',collection_mode:'automatic',currency_code:'USD',items:[{price:{id:'pri_live_plus'},quantity:1}],current_billing_period:{starts_at:new Date(now-60000).toISOString(),ends_at:new Date(now+86400000).toISOString()},scheduled_change:null,...patch});
const evt=(id,resource='adj_a',type='adjustment.created')=>({event_id:id,event_type:type,data:{id:resource,customer_id:'ctm_b',status:'approved'}});
const ledger=(db,id='adj_a')=>db.prepare('SELECT * FROM orna_paddle_live_adjustments WHERE adjustment_id=?').bind(id).first();
test('adjustment webhooks verify provider data, preserve approval state and amounts, deduplicate, flag full refunds and sync actual cancellation while gate is off',async()=>{const {mf,db,env}=await setup();try{
 let current=adj(),subscription=sub(),reads=0;
 const fake=async(url,opt)=>{assert.equal(opt.method,'GET');const path=new URL(url).pathname;reads++;if(path==='/adjustments/adj_a')return Response.json({data:current});if(path==='/transactions/txn_a')return Response.json({data:tx()});if(path==='/subscriptions/sub_a')return Response.json({data:subscription});assert.fail(path);};
 assert.equal(await enqueueLiveEvent(env,evt('evt_a')),true);
 await enqueueLiveEvent(env,evt('evt_a'));assert.deepEqual(await processLiveEvents(env,fake),{processed:1,failed:0});
 let row=await ledger(db);assert.equal(row.user_id,'a');assert.equal(row.status,'pending_approval');assert.equal(row.total_cents,200);assert.equal(row.review_required,0);
 assert.equal((await getEntitlements(db,'a')).effective_plan,'plus');assert.equal((await getEntitlements(db,'b')).effective_plan,'free');
 let last=reads;await enqueueLiveEvent(env,evt('evt_a'));await processLiveEvents(env,fake);assert.equal(reads,last);
 current=adj('adj_a',{status:'approved',updated_at:new Date(now+1).toISOString()});await enqueueLiveEvent(env,evt('evt_update','adj_a','adjustment.updated'));await processLiveEvents(env,fake);
 row=await ledger(db);assert.equal(row.status,'approved');assert.equal(row.review_required,0);
 current=adj();await enqueueLiveEvent(env,evt('evt_late'));await processLiveEvents(env,fake);assert.equal((await ledger(db)).status,'approved');
 current=adj('adj_a',{status:'approved',type:'full',updated_at:new Date(now+2).toISOString(),totals:{total:'500',subtotal:'450',tax:'50',currency_code:'USD'}});
 await enqueueLiveEvent(env,evt('evt_full'));await processLiveEvents(env,fake);assert.equal((await ledger(db)).review_required,1);assert.equal((await getEntitlements(db,'a')).effective_plan,'plus');
 subscription=sub({status:'canceled',current_billing_period:null,started_at:iso});await enqueueLiveEvent(env,evt('evt_cancel_sync'));await processLiveEvents(env,fake);assert.equal((await getEntitlements(db,'a')).effective_plan,'free');
 }finally{await mf.dispose();}});
test('chargeback and reversal are separately auditable; same-timestamp reversal wins; historic subscription cannot overwrite current one',async()=>{const {mf,db,env}=await setup();try{
 let records={adj_a:adj('adj_a',{action:'chargeback',status:'approved',type:'full'}),adj_reverse:adj('adj_reverse',{action:'chargeback_reverse',status:'approved',type:'full',totals:{total:'-200',subtotal:'-180',tax:'-20',currency_code:'USD'}})};
 let historical=false;
 const fake=async(url,opt)=>{assert.equal(opt.method,'GET');const p=new URL(url).pathname;if(p.startsWith('/adjustments/'))return Response.json({data:records[p.split('/').at(-1)]});if(p==='/transactions/txn_a')return Response.json({data:tx(historical?{subscription_id:'sub_old'}:{})});if(p==='/subscriptions/sub_a')return Response.json({data:sub()});assert.fail(p);};
 await enqueueLiveEvent(env,evt('evt_charge'));await processLiveEvents(env,fake);assert.equal((await ledger(db)).review_required,1);
 records.adj_a={...records.adj_a,status:'reversed'};await enqueueLiveEvent(env,evt('evt_reverse'));await enqueueLiveEvent(env,evt('evt_reversal','adj_reverse'));await processLiveEvents(env,fake);
 assert.equal((await ledger(db)).status,'reversed');assert.equal((await ledger(db)).review_required,0);assert.equal((await ledger(db,'adj_reverse')).total_cents,-200);
 records.adj_a={...records.adj_a,status:'approved'};await enqueueLiveEvent(env,evt('evt_stale'));await processLiveEvents(env,fake);assert.equal((await ledger(db)).status,'reversed');
 historical=true;records.adj_old=adj('adj_old',{subscription_id:'sub_old',status:'approved',type:'full'});await enqueueLiveEvent(env,evt('evt_old','adj_old'));await processLiveEvents(env,fake);assert.equal((await ledger(db,'adj_old')).subscription_id,'sub_old');assert.equal((await getEntitlements(db,'a')).effective_plan,'plus');
 }finally{await mf.dispose();}});
test('mismatched ownership and temporary errors remain retryable; unrelated products ignored; invalid resource prefix rejected',async()=>{const {mf,db,env}=await setup();try{
 let fail=true,mismatch=true,unrelated=false;
 const fake=async(url,opt)=>{const p=new URL(url).pathname;if(p.startsWith('/adjustments/')){if(fail)throw Error('timeout');return Response.json({data:adj()});}if(p==='/transactions/txn_a')return Response.json({data:tx(mismatch?{customer_id:'ctm_b'}:unrelated?{items:[{price:{id:'pri_other'},quantity:1}]}:{})});if(p==='/subscriptions/sub_a')return Response.json({data:sub()});assert.fail(p);};
 await assert.rejects(enqueueLiveEvent(env,evt('evt_bad','sub_a')),/invalid_event/);
 await enqueueLiveEvent(env,evt('evt_retry'));assert.equal((await processLiveEvents(env,fake)).failed,1);assert.equal(await ledger(db),null);
 fail=false;assert.equal((await processLiveEvents(env,fake,now+180000)).failed,1);assert.equal(await ledger(db),null);
 mismatch=false;assert.equal((await processLiveEvents(env,fake,now+360000)).processed,1);assert.equal((await ledger(db)).user_id,'a');
 unrelated=true;await enqueueLiveEvent(env,evt('evt_unrelated'));await processLiveEvents(env,fake);assert.equal((await ledger(db)).user_id,'a');
 }finally{await mf.dispose();}});
test('bounded provider scan enqueues missed notifications, advances cursor only after durable enqueue, repeats from beginning to catch status changes',async()=>{const {mf,db,env}=await setup();try{
 let page=0,records=[adj(),adj('adj_b',{status:'approved'})],calls=[];
 const fake=async(url,opt)=>{assert.equal(opt.method,'GET');const u=new URL(url);calls.push(u.pathname);if(u.pathname==='/adjustments'){assert.equal(u.searchParams.get('order_by'),'id[ASC]');if(!u.searchParams.has('after')){page++;return Response.json({data:[records[0]],meta:{pagination:{has_more:true}}});}assert.equal(u.searchParams.get('after'),'adj_a');return Response.json({data:[records[1]],meta:{pagination:{has_more:false}}});}if(u.pathname.startsWith('/adjustments/'))return Response.json({data:records.find(x=>x.id===u.pathname.split('/').at(-1))});if(u.pathname==='/transactions/txn_a')return Response.json({data:tx()});if(u.pathname==='/subscriptions/sub_a')return Response.json({data:sub()});assert.fail(u.pathname);};
 await scanLiveAdjustments(env,fake,now);await processLiveEvents(env,fake);assert.equal((await ledger(db)).status,'pending_approval');
 await scanLiveAdjustments(env,fake,now+3600000);await processLiveEvents(env,fake);assert.equal((await ledger(db,'adj_b')).status,'approved');
 records[0]={...records[0],status:'rejected',updated_at:new Date(now+1).toISOString()};
 await scanLiveAdjustments(env,fake,now+7200000);await processLiveEvents(env,fake);assert.equal((await ledger(db)).status,'rejected');assert.equal(page,2);
 }finally{await mf.dispose();}});
test('several approved partial adjustments covering the full transaction enter the review queue; rejected or reversed amounts do not count',async()=>{const {mf,db,env}=await setup();try{
 const records={adj_a:adj('adj_a',{status:'approved',totals:{total:'300',subtotal:'270',tax:'30',currency_code:'USD'}}),adj_b:adj('adj_b',{status:'approved',action:'credit'}),adj_c:adj('adj_c',{status:'rejected',type:'full'})};
 const fake=async(url,opt)=>{assert.equal(opt.method,'GET');const p=new URL(url).pathname;if(p.startsWith('/adjustments/'))return Response.json({data:records[p.split('/').at(-1)]});if(p==='/transactions/txn_a')return Response.json({data:tx()});if(p==='/subscriptions/sub_a')return Response.json({data:sub()});assert.fail(p);};
 const reviews=()=>db.prepare('SELECT * FROM orna_paddle_live_adjustment_reviews').all();
 await enqueueLiveEvent(env,evt('evt_part1'));await processLiveEvents(env,fake);assert.equal((await reviews()).results.length,0);
 await enqueueLiveEvent(env,evt('evt_part2','adj_b'));await enqueueLiveEvent(env,evt('evt_rejected','adj_c'));await processLiveEvents(env,fake);
 const review=(await reviews()).results[0];assert.equal(review.approved_refund_credit_cents,500);assert.equal(review.direct_review,0);
 records.adj_b={...records.adj_b,status:'reversed'};await enqueueLiveEvent(env,evt('evt_credit_rev','adj_b'));await processLiveEvents(env,fake);assert.equal((await reviews()).results.length,0);
 }finally{await mf.dispose();}});
test('scan retries when direct GET has not reached the listed version; contradictory same-version terminal state is not acknowledged',async()=>{const {mf,db,env}=await setup();try{
 let listed=adj('adj_a',{status:'approved',updated_at:new Date(now+10).toISOString()}),current=adj();
 const fake=async(url,opt)=>{const p=new URL(url).pathname;if(p==='/adjustments')return Response.json({data:[listed],meta:{pagination:{has_more:false}}});if(p.startsWith('/adjustments/'))return Response.json({data:current});if(p==='/transactions/txn_a')return Response.json({data:tx()});if(p==='/subscriptions/sub_a')return Response.json({data:sub()});assert.fail(p);};
 await scanLiveAdjustments(env,fake,now);assert.equal((await processLiveEvents(env,fake)).failed,1);assert.equal(await ledger(db),null);
 current=listed;assert.equal((await processLiveEvents(env,fake,Date.now()+120000)).processed,1);assert.equal((await ledger(db)).status,'approved');
 current={...listed,status:'rejected'};await enqueueLiveEvent(env,evt('evt_contradiction'));assert.equal((await processLiveEvents(env,fake)).failed,1);assert.equal((await ledger(db)).status,'approved');
 }finally{await mf.dispose();}});
