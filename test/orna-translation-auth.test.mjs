import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {createAuth} from '../src/shared/auth/auth.mjs';
import {digest} from '../src/shared/auth/extension.mjs';
const origin='https://swordlab.dev',client='hmbfclcffagnfncehlkdmfmiocdnkkge';
const web='/api/products/orna/translation/config',ext='/api/orna/v1/translation/config';
test('verified Free account configures BYOK, admitted extension gets only its own key, web never exposes key',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'translation-auth'},compatibilityDate:'2026-11-28'}));
 try{
  const db=await mf.getD1Database('AUTH_DB');
  for(const name of ['0001_auth','0002_extension','0004_orna_settings','0012_orna_device_sessions','0013_orna_billing','0014_orna_payment_reconciliation','0023_orna_paddle_live_management','0025_orna_admin_grants','0029_orna_online_leases','0051_orna_translation_config']){
   const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(x=>x.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:client,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),ORNA_TRANSLATION_KEYRING:JSON.stringify({v1:Buffer.alloc(32,7).toString('base64url')}),ORNA_TRANSLATION_KEY_VERSION:'v1',EMAIL:{send:async()=>{}}};
  const ctx={waitUntil:()=>{}};
  const req=(path,method='GET',body,headers={})=>worker.fetch(new Request(origin+path,{method,headers:{origin,'content-type':'application/json','cf-connecting-ip':'198.51.100.10',...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
  const name='Reader',email='translation@example.test',password='test-translation-password-123';
  const signup=await createAuth(env,origin,ctx).handler(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers:{origin,'content-type':'application/json','cf-connecting-ip':'198.51.100.10'},body:JSON.stringify({name,email,password})}));
  assert.equal(signup.status,200);
  await db.prepare('UPDATE user SET emailVerified=1 WHERE email=?').bind(email).run();
  const login=await req('/api/auth/sign-in/email','POST',{email,password});assert.equal(login.status,200,await login.clone().text());
  const cookie=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; '),session={cookie};
  const {id}=await db.prepare('SELECT id FROM user WHERE email=?').bind(email).first();
  const token='d'.repeat(43),header={authorization:'Bearer '+token},now=Date.now();
  await db.prepare('INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at,lease_expires_at,last_active_at,browser,platform) VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(crypto.randomUUID(),id,client,await digest('r'.repeat(43)),await digest(token),now+3600000,now,now+180000,now,'edge','mac').run();
  const key='sk-test-auth-flow-1234567890';
  assert.equal((await req(web)).status,401);assert.equal((await req(ext)).status,401);
  assert.equal((await req(ext,'GET',undefined,session)).status,401);
  assert.equal((await req(web,'GET',undefined,header)).status,401);
  assert.equal((await req(web,'POST',{model:'deepseek-flash',api_key:key},{cookie,origin:'https://evil.test'})).status,403);
  assert.deepEqual(await (await req(web,'GET',undefined,session)).json(),{configured:false});
  const saved=await req(web,'POST',{model:'deepseek-flash',api_key:key},session);assert.equal(saved.status,200,await saved.clone().text());
  assert.deepEqual(await saved.json(),{configured:true,model:'deepseek-flash'});
  const retrieved=await req(ext,'GET',undefined,header);assert.equal(retrieved.status,200,await retrieved.clone().text());
  assert.equal(retrieved.headers.get('cache-control'),'no-store');
  assert.deepEqual(await retrieved.json(),{configured:true,model:'deepseek-flash',api_key:key});
  assert.deepEqual(await (await req(web,'GET',undefined,session)).json(),{configured:true,model:'deepseek-flash'});
  assert.equal((await req(ext,'POST',{model:'deepseek-v4-pro'},header)).status,405);
  assert.equal((await req(ext+'?user_id=other','GET',undefined,header)).status,400);
  assert.equal((await req(web,'POST',{model:'deepseek-v4-pro'},session)).status,200);
  assert.deepEqual(await (await req(ext,'GET',undefined,header)).json(),{configured:true,model:'deepseek-v4-pro',api_key:key});
  assert.equal((await req(web,'DELETE',undefined,{cookie,origin:'https://evil.test'})).status,403);
  assert.equal((await req(web,'DELETE',undefined,session)).status,200);
  assert.deepEqual(await (await req(ext,'GET',undefined,header)).json(),{configured:false});
 }finally{await mf.dispose();}
});
