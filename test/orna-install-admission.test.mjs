import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {downloadEnv,downloadObject} from './fixtures/download-signing.mjs';
const origin='https://swordlab.dev',base='/api/products/orna/install/crx',pkg='/products/orna/download/package.crx';
const chromePkg='/products/orna/download/chrome/package.crx',chromeProfile=base+'/profile/chrome',chromeRoutes=[base+'/chrome',chromeProfile,chromePkg,base+'/chrome/windows',base+'/chrome/windows/authorize.cmd'];
const id='a'.repeat(32),version='1.0.88',key='orna/crx/releases/'+'b'.repeat(64)+'/Orna-'+version+'.crx';
const asset='https://assets.swordlab.dev/'+key;
const xml='<?xml version="1.0" encoding="UTF-8"?>\n<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+id+'"><updatecheck codebase="'+asset+'" version="'+version+'"/></app></gupdate>';
test('initial installation requires verified membership after durable cutover; native update and removal remain independent',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'install'},compatibilityDate:'2026-11-28'}));
 const originalFetch=globalThis.fetch;
 try{
  const db=await mf.getD1Database('AUTH_DB'),messages=[],tasks=[],objects=[];
  for(const file of ['0001_auth.sql','0004_orna_settings.sql','0006_orna_pdf_storage.sql','0007_orna_online_pdf_preference.sql','0045_orna_pdf_provider_settings.sql','0043_orna_reader_preference.sql','0013_orna_billing.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0025_orna_admin_grants.sql','0031_orna_automatic_trial.sql','0035_orna_retention_deadline.sql','0036_orna_trial_retention_deadline.sql','0037_orna_disable_retention_scheduling.sql','0038_account_waitlist.sql','0039_orna_memberships.sql','0040_orna_product_waitlist.sql']){
   const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const env={...downloadEnv,AUTH_DB:db,AUTH_ORIGIN:origin,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),EMAIL:{send:async m=>messages.push(m)},TURNSTILE_SECRET_KEY:'test',TURNSTILE_SITE_KEY:'test',ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{
   get:async k=>{objects.push(k);return {size:xml.length,body:xml,text:async()=>xml};},head:async k=>{objects.push(k);return downloadObject(k);}
  }};
  const ctx={waitUntil:p=>tasks.push(p)};
  const req=(path,cookie,method='GET')=>worker.fetch(new Request(path.startsWith('https:')?path:origin+path,{method,headers:cookie?{cookie}:{}}),env,ctx);
  const post=(path,body,ip)=>worker.fetch(new Request(origin+path,{method:'POST',headers:{origin,'Content-Type':'application/json','cf-connecting-ip':ip},body:JSON.stringify(body)}),env,ctx);
  globalThis.fetch=async input=>String(input).includes('challenges.cloudflare.com/turnstile/v0/siteverify')?Response.json({success:true,hostname:'swordlab.dev'}):originalFetch(input);
  async function register(email,ip){
   const password='installation-test-password';
   const signup=await post('/api/auth/sign-up/email',{name:'Reader',email,password,turnstileToken:'valid',productIntent:'orna_install',callbackURL:'https://evil.test/'},ip);
   assert.equal(signup.status,200,await signup.clone().text());
   const mail=messages.find(m=>m.to===email&&m.subject==='Welcome to SwordLab — verify your email');
   const link=new URL(mail.text.match(/https:\/\/[^\s]+/)[0]);
   assert.equal(new URL(link.searchParams.get('callbackURL'),origin).href,origin+'/account/?verified=1&product=orna&view=install');
   await worker.fetch(new Request(link),env,ctx);await Promise.all(tasks);
   const login=await post('/api/auth/sign-in/email',{email,password},ip);
   assert.equal(login.status,200,await login.clone().text());
   const cookie=login.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');
   const session=await (await req('/api/auth/get-session',cookie)).json();return {cookie,id:session.user.id};
  }
  const old=await register('old@example.test','198.51.100.11');
  assert.equal((await req(base)).status,200);
  // Chrome requires a verified account even on the legacy deployment.
  for(const path of chromeRoutes)assert.equal((await req(path)).status,401,path);
  assert.equal((await req('https://assets.swordlab.dev/orna/crx/profiles/Orna-edge.mobileconfig')).status,307);
  const cutover=(await readFile(new URL('../scripts/sql/orna-membership-cutover.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'').trim();
  await db.prepare(cutover).run();env.ORNA_ADMISSION_MODE='waitlist';
  const next=await register('new@example.test','198.51.100.12');
  const routes=[base,base+'/windows',base+'/windows/authorize.cmd',base+'/profile/edge',pkg];
  objects.length=0;
  for(const path of routes){
   assert.equal((await req(path)).status,401,path);
   const denied=await req(path,next.cookie);assert.equal(denied.status,403,path);assert.equal((await denied.json()).error,'orna_activation_required');
  }
  assert.equal((await req(pkg,undefined,'HEAD')).status,401);
  assert.equal((await req('https://assets.swordlab.dev/orna/crx/profiles/Orna-edge.mobileconfig')).status,403);
  for(const path of chromeRoutes){
   assert.equal((await req(path)).status,401,path);
   const denied=await req(path,next.cookie);assert.equal(denied.status,403,path);assert.equal((await denied.json()).error,'orna_activation_required');
  }
  assert.equal((await req(chromePkg,undefined,'HEAD')).status,401);
  assert.equal((await req('https://assets.swordlab.dev/orna/crx/profiles/Orna-chrome.mobileconfig')).status,404);
  assert.deepEqual(objects,[]);
  await db.prepare("INSERT INTO orna_waitlist(id,email,requested_at,approved_at,expires_at,delivery) VALUES ('pending','new@example.test',1,2,?,'sent')").bind(Date.now()+3600000).run();
  assert.equal((await req(base,next.cookie)).status,403);
  for(const path of routes){const res=await req(path,old.cookie);assert.equal(res.status,path===pkg?307:200,path);}
  const meta=await (await req(base,old.cookie)).json();assert.equal(meta.url,asset);assert.equal(meta.install_url,pkg);
  const direct=await req(pkg,old.cookie);assert.equal(new URL(direct.headers.get('location')).pathname,'/swordlab-downloads/'+key);
  assert.equal((await req(pkg,old.cookie,'HEAD')).status,307);
  await db.prepare("INSERT INTO orna_memberships(user_id,activated_at,source) VALUES (?,?,'activation')").bind(next.id,Date.now()).run();
  assert.equal((await req(base,next.cookie)).status,200);
  // Explicit membership permits both browsers regardless of plan.
  await db.prepare('DELETE FROM orna_trials WHERE user_id=?').bind(next.id).run();
  objects.length=0;
  for(const path of chromeRoutes)assert.equal((await req(path,next.cookie)).status,path===chromePkg?307:200,path);
  assert.ok(objects.length>0);
  // The actual Console API must support Free accounts, without changing cloud settings.
  const settingsPath='/api/products/orna/settings';
  const settings=await req(settingsPath,next.cookie);
  assert.equal(settings.status,200,await settings.clone().text());
  const before=await settings.json();
  assert.equal(before.reader_enabled,false);assert.equal(before.sync_mode,'off');
  const save=async (enabled,version)=>worker.fetch(new Request(origin+settingsPath,{method:'POST',headers:{cookie:next.cookie,origin,'Content-Type':'application/json'},body:JSON.stringify({reader_enabled:enabled,expected_reader_updated_at:version})}),env,ctx);
  const enabled=await save(true,null);
  assert.equal(enabled.status,200,await enabled.clone().text());
  const preference=await enabled.json();assert.equal(preference.reader_enabled,true);assert.equal(preference.sync_mode,'off');
  assert.equal((await save(false,null)).status,409);
  assert.equal((await (await save(false,preference.reader_preference_updated_at)).json()).reader_enabled,false);
  // Existing active Pro trial and an independent Plus grant are eligible.
  const now=Date.now();
  await db.prepare('INSERT OR REPLACE INTO orna_trials(user_id,started_at,ends_at) VALUES (?,?,?)').bind(old.id,now-1000,now-1000+7*86400000).run();
  await db.prepare("INSERT INTO orna_admin_grants(user_id,plan,started_at,ends_at,updated_by) VALUES (?,'plus',?,?,'test')").bind(next.id,now-1000,now+3600000).run();
  for(const cookie of [old.cookie,next.cookie]){
   const metadata=await req(base+'/chrome',cookie);
   assert.equal(metadata.status,200);
   assert.equal((await metadata.json()).install_url,chromePkg);
   const profile=await req(chromeProfile,cookie);assert.equal(profile.status,200);
   assert.equal(new URL((await profile.json()).url).pathname,'/swordlab-downloads/orna/crx/profiles/Orna-chrome.mobileconfig');
   const pkgResponse=await req(chromePkg,cookie);assert.equal(pkgResponse.status,307);
   assert.equal(new URL(pkgResponse.headers.get('location')).pathname,'/swordlab-downloads/'+key);
   assert.equal((await req(chromePkg,cookie,'HEAD')).status,307);
  }
  // Expiry does not affect installation on any route.
  await db.prepare('UPDATE orna_admin_grants SET ends_at=? WHERE user_id=?').bind(now-1,next.id).run();
  objects.length=0;
  for(const path of chromeRoutes)assert.equal((await req(path,next.cookie)).status,path===chromePkg?307:200,path);
  assert.ok(objects.length>0);
  // Paid active subscription is another eligible source.
  await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'pro','active',?,?,0,?)").bind(next.id,now-1000,now+3600000,now).run();
  assert.equal((await req(base+'/chrome',next.cookie)).status,200);
  const originalHead=env.DOWNLOADS.head;
  env.DOWNLOADS.head=async k=>k.endsWith('Orna-chrome.mobileconfig')?null:originalHead(k);
  assert.equal((await req(base+'/chrome',next.cookie)).status,503);
  assert.equal((await req(chromeProfile,next.cookie)).status,503);
  env.DOWNLOADS.head=originalHead;
  delete env.ORNA_ADMISSION_MODE;
  assert.equal((await req(base)).status,401);
  assert.equal((await req(base+'/windows/remove.cmd')).status,200);
  assert.equal((await req(base+'/chrome/windows/remove.cmd')).status,200);
  assert.equal((await req('https://assets.swordlab.dev/orna/crx/update.xml')).status,200);
  assert.equal((await req(asset)).status,307);
  assert.equal((await req(base+'/unknown')).status,404);
  assert.equal((await req(pkg,old.cookie,'POST')).status,405);
 }finally{globalThis.fetch=originalFetch;await mf.dispose();}
});
