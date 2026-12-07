import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {createAuth} from '../src/shared/auth/auth.mjs';

test('Retain initialization is owner-bound, live-only, read-only and independent of purchase gates',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'retain-test'},compatibilityDate:'2026-10-26'}));
 try{
  const db=await mf.getD1Database('AUTH_DB');
  for(const file of ['0001_auth.sql','0014_orna_payment_reconciliation.sql']){
   const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(x=>x.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const origin='https://swordlab.dev',env={AUTH_DB:db,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),EMAIL:{send:async()=>{}},ORNA_COMMERCIALIZATION_ENABLED:'false',ORNA_CHECKOUT_ENABLED:'false'};
  const ctx={waitUntil:()=>{}};
  const headers={origin,'cf-connecting-ip':'198.51.100.10','content-type':'application/json'};
  const request=(path,body,extra={})=>worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{...headers,...extra},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
  async function login(name){
   const email=name.toLowerCase().replaceAll(' ','-')+'@example.test',password='retain-fixture-password-123';
   // Create a real Better Auth account and session; only the email delivery
   // and email-verification transition are fixture operations in isolated D1.
   const signup=await createAuth(env,origin,ctx).handler(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers,body:JSON.stringify({name,email,password})}));
   assert.equal(signup.status,200,await signup.clone().text());
   await db.prepare('UPDATE user SET emailVerified=1 WHERE email=?').bind(email).run();
   const session=await request('/api/auth/sign-in/email',{email,password});
   assert.equal(session.status,200,await session.clone().text());
   const cookie=session.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
   const user=(await (await request('/api/auth/get-session',undefined,{cookie})).json()).user;
   assert.equal(user.emailVerified,true);
   return {cookie,id:user.id};
  }
  const a=await login('Reader A'),b=await login('Reader B');
  const path='/api/products/orna/retain/v1/initialize';
  const read=(who=a,suffix='',extra={})=>request(path+suffix,undefined,{cookie:who.cookie,...extra});
  assert.equal((await request(path)).status,401);
  assert.equal((await request(path,undefined,{authorization:'Bearer '+'a'.repeat(43)})).status,401);
  assert.equal((await request(path,{}, {cookie:a.cookie})).status,405);
  assert.equal((await read(a,'',{origin:'https://evil.test'})).status,403);
  assert.equal((await read(a,'?user_id='+encodeURIComponent(b.id))).status,400);
  assert.deepEqual(await (await read()).json(),{initialize:null});
  env.PADDLE_LIVE_CLIENT_TOKEN='live_fixture';
  await db.prepare("INSERT INTO orna_payment_identities(user_id,provider,customer_id,subscription_id) VALUES (?,'paddle_live','ctm_other','sub_other')").bind(b.id).run();
  assert.deepEqual(await (await read()).json(),{initialize:null},'foreign identity must never leak');
  assert.deepEqual(await (await read(b)).json(),{initialize:{token:'live_fixture',pwCustomer:{id:'ctm_other'}}});
  await db.prepare("INSERT INTO orna_payment_identities(user_id,provider,customer_id,subscription_id) VALUES (?,'paddle_sandbox','ctm_sandbox','sub_sandbox')").bind(a.id).run();
  assert.deepEqual(await (await read()).json(),{initialize:null});
  await db.prepare("UPDATE orna_payment_identities SET provider='paddle_live',customer_id='invalid' WHERE user_id=?").bind(a.id).run();
  assert.equal((await read()).status,503);
  await db.prepare("UPDATE orna_payment_identities SET customer_id='ctm_owner',subscription_id='sub_owner' WHERE user_id=?").bind(a.id).run();
  const expected={initialize:{token:'live_fixture',pwCustomer:{id:'ctm_owner'}}};
  for(const commercial of ['false','true']){
   env.ORNA_COMMERCIALIZATION_ENABLED=commercial;
   const result=await read();
   assert.equal(result.status,200,await result.clone().text());
   assert.equal(result.headers.get('cache-control'),'no-store');
   assert.deepEqual(await result.json(),expected);
   assert.equal((await request('/api/products/orna/billing/v1/checkout',undefined,{cookie:a.cookie})).status,404);
  }
  env.PADDLE_LIVE_CLIENT_TOKEN='test_fixture';
  assert.equal((await read()).status,503);
  env.PADDLE_LIVE_CLIENT_TOKEN='live_fixture';
  await db.prepare('UPDATE user SET emailVerified=0 WHERE id=?').bind(b.id).run();
  assert.equal((await read(b)).status,401);
  // No records were provisioned or changed by the new API.
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_payment_identities').first()).n,2);
 }finally{await mf.dispose();}
});
