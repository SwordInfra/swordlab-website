import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {downloadEnv,downloadObject} from './fixtures/download-signing.mjs';
const origin='https://swordlab.dev',base='/api/products/orna/install/crx',pkg='/products/orna/download/package.crx';
const id='a'.repeat(32),version='1.0.88',key='orna/crx/releases/'+'b'.repeat(64)+'/Orna-'+version+'.crx';
const asset='https://assets.swordlab.dev/'+key;
const xml='<?xml version="1.0" encoding="UTF-8"?>\n<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+id+'"><updatecheck codebase="'+asset+'" version="'+version+'"/></app></gupdate>';
test('initial installation requires verified membership after durable cutover; native update and removal remain independent',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'install'},compatibilityDate:'2026-11-28'}));
 const originalFetch=globalThis.fetch;
 try{
  const db=await mf.getD1Database('AUTH_DB'),messages=[],tasks=[],objects=[];
  for(const file of ['0001_auth.sql','0013_orna_billing.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0025_orna_admin_grants.sql','0031_orna_automatic_trial.sql','0035_orna_retention_deadline.sql','0036_orna_trial_retention_deadline.sql','0037_orna_disable_retention_scheduling.sql','0038_account_waitlist.sql','0039_orna_memberships.sql','0040_orna_product_waitlist.sql']){
   const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const env={...downloadEnv,AUTH_DB:db,AUTH_ORIGIN:origin,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),EMAIL:{send:async m=>messages.push(m)},TURNSTILE_SECRET_KEY:'test',TURNSTILE_SITE_KEY:'test',ORNA_CRX_INSTALL_ENABLED:'true',ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{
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
  assert.deepEqual(objects,[]);
  await db.prepare("INSERT INTO orna_waitlist(id,email,requested_at,approved_at,expires_at,delivery) VALUES ('pending','new@example.test',1,2,?,'sent')").bind(Date.now()+3600000).run();
  assert.equal((await req(base,next.cookie)).status,403);
  for(const path of routes){const res=await req(path,old.cookie);assert.equal(res.status,path===pkg?307:200,path);}
  const meta=await (await req(base,old.cookie)).json();assert.equal(meta.url,asset);assert.equal(meta.install_url,pkg);
  const direct=await req(pkg,old.cookie);assert.equal(new URL(direct.headers.get('location')).pathname,'/swordlab-downloads/'+key);
  assert.equal((await req(pkg,old.cookie,'HEAD')).status,307);
  await db.prepare("INSERT INTO orna_memberships(user_id,activated_at,source) VALUES (?,?,'activation')").bind(next.id,Date.now()).run();
  assert.equal((await req(base,next.cookie)).status,200);
  delete env.ORNA_ADMISSION_MODE;
  assert.equal((await req(base)).status,401);
  assert.equal((await req(base+'/windows/remove.cmd')).status,200);
  assert.equal((await req('https://assets.swordlab.dev/orna/crx/update.xml')).status,200);
  assert.equal((await req(asset)).status,307);
  assert.equal((await req(base+'/unknown')).status,404);
  assert.equal((await req(pkg,old.cookie,'POST')).status,405);
 }finally{globalThis.fetch=originalFetch;await mf.dispose();}
});
