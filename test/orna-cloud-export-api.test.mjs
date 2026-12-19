import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {createAuth} from '../src/shared/auth/auth.mjs';

test('metadata portability requires verified web session and current password, works without a subscription or sync',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'cloud-export-test'},compatibilityDate:'2026-11-28'}));
 try{
  const db=await mf.getD1Database('AUTH_DB');
  for(const file of ['0001_auth','0003_orna_progress','0005_orna_library','0017_orna_progress_operation_time','0041_orna_cloud_export','0004_orna_settings','0008_orna_pdf_objects','0028_orna_pdf_upload_reservations','0042_orna_cloud_reset','0050_orna_reading_activity']){
   const sql=(await readFile(new URL('../migrations/auth/'+file+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const origin='https://swordlab.dev',env={AUTH_DB:db,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),EMAIL:{send:async()=>{}},ORNA_ADMISSION_MODE:'waitlist'};
  const ctx={waitUntil:()=>{}},password='test-export-password-123';
  const headers={origin,'content-type':'application/json','cf-connecting-ip':'198.51.100.10'};
  const req=(path,body,extra={})=>worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{...headers,...extra},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
  async function login(name,ip){
   const email=name+'@example.test',extra={'cf-connecting-ip':ip};
   const signup=await createAuth(env,origin,ctx).handler(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers:{...headers,...extra},body:JSON.stringify({name,email,password})}));assert.equal(signup.status,200,await signup.clone().text());
   await db.prepare('UPDATE user SET emailVerified=1 WHERE email=?').bind(email).run();
   const response=await req('/api/auth/sign-in/email',{email,password},extra);assert.equal(response.status,200,await response.clone().text());
   const cookie=response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
   const {user}=await (await req('/api/auth/get-session',undefined,{cookie,...extra})).json();return {cookie,id:user.id,...extra};
  }
  const a=await login('reader-a','198.51.100.11'),b=await login('reader-b','198.51.100.12');
  const start='/api/products/orna/data/v1/export',page=start+'/page';
  const get=(path,body,who=a,extra={})=>req(path,body,{cookie:who.cookie,'cf-connecting-ip':who['cf-connecting-ip'],...extra});
  assert.equal((await req(start,{password})).status,401);
  assert.equal((await get(start,undefined)).status,405);
  assert.equal((await get(start,{password},a,{origin:'https://evil.test'})).status,403);
  assert.equal((await get(start+'?user_id='+b.id,{password})).status,400);
  assert.equal((await get(start,{password,user_id:b.id})).status,400);
  const wrong=await get(start,{password:'incorrect'});assert.equal(wrong.status,403,await wrong.clone().text());assert.equal((await wrong.json()).error,'export_password_invalid');
  for(const [who,n] of [[a,17],[b,99]])await db.prepare('INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at) VALUES (?,?,?,1,?,?,1)').bind(who.id,'p'.repeat(43),n,'d'.repeat(36),'m'.repeat(36)).run();
  const first=await get(start,{password});assert.equal(first.status,200,await first.clone().text());assert.equal(first.headers.get('cache-control'),'no-store');
  const {next}=await first.json();assert.equal((await get(page,{cursor:next},b)).status,403);
  const catalog=await (await get(page,{cursor:next})).json();assert.deepEqual(catalog.items,[]);
  const progress=await (await get(page,{cursor:catalog.next})).json();assert.deepEqual(progress.items,[{key:'p'.repeat(43),page:17,updated_at:1,operation_at:null}]);const activity=await (await get(page,{cursor:progress.next})).json();assert.equal(activity.section,'reading_activity');assert.deepEqual(activity.items,[]);assert.equal(activity.next,null);
  await db.prepare('DELETE FROM session WHERE userId=?').bind(a.id).run();assert.equal((await get(page,{cursor:next})).status,401);
 }finally{await mf.dispose();}
});
