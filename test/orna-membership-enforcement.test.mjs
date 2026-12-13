import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {SignJWT,generateKeyPair,exportJWK} from 'jose';
import worker from '../src/index.mjs';
import {ornaProductAccessAllowed} from '../src/products/orna/membership.mjs';
import {digest,randomToken,issueCode} from '../src/shared/auth/extension.mjs';

const origin='https://swordlab.dev',client='a'.repeat(32),key='A'.repeat(43);
const product='/api/products/orna',extension='/api/orna/v1';
const denied={error:'orna_activation_required',schema_version:1,activation_url:origin+'/products/orna/activate/'};

test('membership gate covers web, device credentials, stale codes and PDF tickets before side effects',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'enforcement'},compatibilityDate:'2026-11-28'}));
 const originalFetch=globalThis.fetch;
 try{
  const db=await mf.getD1Database('AUTH_DB'),now=Date.now(),messages=[],tasks=[];
  for(const name of (await readdir(new URL('../migrations/auth/',import.meta.url))).filter(x=>x.endsWith('.sql')).sort()){
   const sql=(await readFile(new URL('../migrations/auth/'+name,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const env={AUTH_DB:db,AUTH_ORIGIN:origin,ORNA_CRX_EXTENSION_ID:client,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),TURNSTILE_SECRET_KEY:'test',TURNSTILE_SITE_KEY:'test',EMAIL:{send:async m=>messages.push(m)},ORNA_COMMERCIALIZATION_ENABLED:'true',ORNA_CHECKOUT_ENABLED:'true',ORNA_STORAGE:{get(){assert.fail('unexpected R2 get');},head(){assert.fail('unexpected R2 head');},put(){assert.fail('unexpected R2 write');}}};
  const team='https://membership-test.cloudflareaccess.com',aud='b'.repeat(64);
  env.ADMIN_ACCESS_TEAM_DOMAIN=team;env.ADMIN_ACCESS_AUD=aud;
  const {publicKey,privateKey}=await generateKeyPair('RS256');
  const jwk={...await exportJWK(publicKey),kid:'membership',alg:'RS256',use:'sig'};
  const jwt=await new SignJWT({}).setProtectedHeader({alg:'RS256',kid:'membership'}).setIssuer(team).setAudience(aud).setSubject('operator').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  globalThis.fetch=async(input,init)=>String(input)===team+'/cdn-cgi/access/certs'?Response.json({keys:[jwk]}):String(input).includes('challenges.cloudflare.com/turnstile/v0/siteverify')?Response.json({success:true,hostname:'swordlab.dev'}):originalFetch(input,init);
  const req=(path,body,headers={},method=body===undefined?'GET':'POST')=>worker.fetch(new Request(origin+path,{method,headers:{origin,'content-type':'application/json','cf-connecting-ip':'198.51.100.10',...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,{waitUntil:p=>tasks.push(p)});
  const password='membership-test-password-123';
  async function register(email,ip){
   const headers={'cf-connecting-ip':ip};
   const r=await req('/api/auth/sign-up/email',{name:'Reader',email,password,turnstileToken:'valid'},headers);
   assert.equal(r.status,200,await r.clone().text());
   const msg=messages.find(m=>m.to===email&&m.subject==='Welcome to SwordLab — verify your email');
   assert.equal((await worker.fetch(new Request(msg.text.match(/https:\/\/[^\s]+/)[0]),env,{waitUntil:p=>tasks.push(p)})).status,302);
   await Promise.all(tasks);
   const login=await req('/api/auth/sign-in/email',{email,password},headers);
   assert.equal(login.status,200,await login.clone().text());
   const cookie=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
   const session=await (await req('/api/auth/get-session',undefined,{cookie})).json();
   return {cookie,id:session.user.id,sessionId:session.session.id};
  }
  const existing=await register('existing@example.test','198.51.100.11');
  const authorization=async()=>{const verifier=randomToken();return {verifier,auth:{client_id:client,redirect_uri:'https://'+client+'.chromiumapp.org/swordlab',state:randomToken(),code_challenge:await digest(verifier),code_challenge_method:'S256'}};};
  const first=await authorization();
  assert.equal((await req('/api/account/authorize',first.auth,{cookie:existing.cookie})).status,200);
  const preflight=(await readFile(new URL('../scripts/sql/orna-cutover-preflight.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'').trim();
  const beforeCutover=await db.prepare(preflight).first();
  assert.equal(beforeCutover.cutover_markers,0);
  assert.equal(beforeCutover.accounts,1);
  assert.equal(beforeCutover.memberships,0);
  assert.equal(beforeCutover.membership_trigger_count,9);
  assert.equal(beforeCutover.uncopied_legacy_applications,0);
  const cutover=(await readFile(new URL('../scripts/sql/orna-membership-cutover.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'').trim();
  await db.prepare(cutover).run();
  env.ORNA_ADMISSION_MODE='waitlist';
  const afterCutover=await db.prepare(preflight).first();
  assert.equal(afterCutover.cutover_markers,1);
  assert.equal(afterCutover.memberships,beforeCutover.accounts);
  assert.equal(afterCutover.trials,beforeCutover.trials);
  assert.equal(afterCutover.subscriptions,beforeCutover.subscriptions);
  assert.equal(afterCutover.legacy_trial_registrations,beforeCutover.legacy_trial_registrations);
  const newcomer=await register('new@example.test','198.51.100.12'),web={cookie:newcomer.cookie};
  const paid=await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,updated_at) VALUES (?,'plus','active',?,?,?)").bind(existing.id,now-1000,now+3600000,now).run();
  assert.ok(paid.success);
  const assertDenied=async(response,label)=>{assert.equal(response.status,403,label+': '+await response.clone().text());assert.deepEqual(await response.json(),denied,label);};
  assert.equal((await req('/api/auth/get-session',undefined,web)).status,200);
  assert.equal((await req(product+'/admission/v1/status',undefined,web)).status,200);
  assert.equal((await req(product+'/billing/v1/config')).status,200);
  const webRoutes=[
   ['/api/account/authorize',first.auth],
   [product+'/devices'],[product+'/devices',{device_id:crypto.randomUUID()}],
   [product+'/settings'],[product+'/settings',{sync_mode:'off'}],
   [product+'/retain/v1/initialize'],[product+'/billing/v1/usage'],[product+'/billing/v1/cloud-usage'],
   [product+'/billing/v1/entitlements'],[product+'/billing/v1/trial'],[product+'/billing/v1/trial',{confirm:true}],
   [product+'/billing/v1/checkout'],[product+'/billing/v1/checkout',{plan:'plus'}],
   [product+'/billing/v1/checkout/link',{transaction_id:'txn_example'}],
   [product+'/billing/v1/checkout/recover',{}],[product+'/billing/v1/checkout/abandon',{confirm:true}],
   ...['portal','cancel','resume','sync','preview','change'].map(op=>[product+'/billing/v1/subscription/'+op,{}])
  ];
  for(const [path,body] of webRoutes)await assertDenied(await req(path,body,web),path);
  assert.equal((await req(product+'/billing/v1/entitlements',undefined,{cookie:existing.cookie})).status,200);
  assert.equal((await req(product+'/devices',undefined,{cookie:existing.cookie})).status,200);
  await assertDenied(await req('/admin/orna/preview/paddle/status',undefined,{...web,'cf-access-jwt-assertion':jwt}),'sandbox account transaction');
  // Exercise the real, Access-protected admin grant API after cutover.
  const grantHeaders={'cf-access-jwt-assertion':jwt};
  const grantPath=id=>'/admin/api/orna/users/'+id+'/entitlement';
  const grantBody={plan:'pro',ends_at:now+3600000,reason:'post-cutover acceptance'};
  assert.equal((await req(grantPath(existing.id),grantBody,{},'PUT')).status,403);
  const gift=await req(grantPath(existing.id),grantBody,grantHeaders,'PUT');
  assert.equal(gift.status,200,await gift.clone().text());
  assert.equal((await gift.json()).entitlement.effective_plan,'pro');
  const existingEntitlements=async()=>(await req(product+'/billing/v1/entitlements',undefined,{cookie:existing.cookie})).json();
  assert.equal((await existingEntitlements()).effective_plan,'pro');
  const removeGift=await req(grantPath(existing.id),{plan:'free',ends_at:null},grantHeaders,'PUT');
  assert.equal(removeGift.status,200,await removeGift.clone().text());
  assert.equal((await existingEntitlements()).effective_plan,'plus');
  assert.equal((await db.prepare('SELECT plan FROM orna_subscriptions WHERE user_id=?').bind(existing.id).first()).plan,'plus');
  // A grant may be staged for a verified account before Orna activation,
  // but must not create membership or bypass admission.
  const newcomerGift=await req(grantPath(newcomer.id),grantBody,grantHeaders,'PUT');
  assert.equal(newcomerGift.status,200,await newcomerGift.clone().text());
  assert.equal((await newcomerGift.json()).entitlement.effective_plan,'pro');
  assert.equal(await db.prepare('SELECT user_id FROM orna_memberships WHERE user_id=?').bind(newcomer.id).first(),null);
  await assertDenied(await req(product+'/billing/v1/entitlements',undefined,web),'grant');
  await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,updated_at) VALUES (?,'pro','active',?,?,?)").bind(newcomer.id,now-1000,now+3600000,now).run();
  await assertDenied(await req(product+'/billing/v1/entitlements',undefined,web),'paid without membership');
  const createCode=async user=>{const {auth,verifier}=await authorization();const code=new URL(await issueCode(db,auth,user.sessionId,client)).searchParams.get('code');return {client_id:client,redirect_uri:auth.redirect_uri,code,code_verifier:verifier,session_version:2};};
  const oldCode=await createCode(newcomer);
  await assertDenied(await req(extension+'/account/token',oldCode),'stale authorization code');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_device_session WHERE user_id=?').bind(newcomer.id).first()).n,0);
  const existingCode=await createCode(existing);
  const existingDevice=await req(extension+'/account/token',existingCode);
  assert.equal(existingDevice.status,200,await existingDevice.clone().text());
  const active=await existingDevice.json();
  assert.equal((await req(extension+'/account/me',undefined,{authorization:'Bearer '+active.access_token})).status,200);
  // Simulate persisted credentials from an older server or interrupted deployment.
  const access=randomToken(),refresh=randomToken(),previousAccess=randomToken(),previousRefresh=randomToken(),legacy=randomToken(),upgradeReplay=randomToken(),deviceId=crypto.randomUUID(),lease=Date.now()+180000;
  await db.prepare('INSERT INTO orna_device_session(id,user_id,client_id,access_hash,refresh_hash,access_expires_at,previous_access_hash,previous_refresh_hash,previous_access_expires_at,created_at,lease_expires_at,last_active_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').bind(deviceId,newcomer.id,client,await digest(access),await digest(refresh),lease,await digest(previousAccess),await digest(previousRefresh),lease,now,lease,now).run();
  await db.prepare('INSERT INTO extension_session(token_hash,client_id,session_id,expires_at) VALUES (?,?,?,?)').bind(await digest(legacy),client,newcomer.sessionId,lease).run();
  await db.prepare('UPDATE orna_device_session SET legacy_hash=? WHERE id=?').bind(await digest(upgradeReplay),deviceId).run();
  const snapshot=()=>db.prepare('SELECT * FROM orna_device_session WHERE id=?').bind(deviceId).first(),before=await snapshot();
  const device={authorization:'Bearer '+access};
  const deviceRoutes=[
   ['/account/me'],['/account/heartbeat',{}],['/settings'],['/settings',{}],['/billing/entitlements'],['/billing/trial'],['/billing/trial',{confirm:true}],
   ...['consent','list','push'].map(op=>['/library/'+op,{}]),
   ...['pull','push'].map(op=>['/progress/'+op,{}]),
   ['/pdf-metadata/'+key,{}],['/pdf-metadata/'+key+'/cover'],
   ['/pdf/'+key],['/pdf/'+key,{},'PUT'],['/pdf/'+key+'/content'],
   ...['open','open-direct','upload-start','upload-part','upload-complete','upload-abort'].map(op=>['/pdf/'+key+'/'+op,{}])
  ];
  for(const [path,body,method] of deviceRoutes)await assertDenied(await req(extension+path,body,device,method),path);
  await assertDenied(await req(extension+'/account/me',undefined,{authorization:'Bearer '+previousAccess}),'previous access');
  await assertDenied(await req(extension+'/account/me',undefined,{authorization:'Bearer '+legacy}),'legacy access');
  await assertDenied(await req(extension+'/account/upgrade',{client_id:client,next_access_token:randomToken(),next_refresh_token:randomToken()},{authorization:'Bearer '+legacy}),'legacy upgrade');
  await assertDenied(await req(extension+'/account/upgrade',{client_id:client,next_access_token:access,next_refresh_token:refresh},{authorization:'Bearer '+upgradeReplay}),'legacy upgrade replay');
  await assertDenied(await req(extension+'/account/refresh',{client_id:client,refresh_token:refresh,next_access_token:randomToken(),next_refresh_token:randomToken()}),'refresh');
  await assertDenied(await req(extension+'/account/refresh',{client_id:client,refresh_token:previousRefresh,next_access_token:access,next_refresh_token:refresh}),'refresh replay');
  const ticket=await new SignJWT({key,session:'device:'+deviceId}).setProtectedHeader({alg:'HS256'}).setIssuer('swordlab-orna-pdf').setAudience('orna-pdf-reader').setSubject(newcomer.id).setExpirationTime('2h').sign(new TextEncoder().encode('orna-pdf-read-v1:'+env.BETTER_AUTH_SECRET));
  await assertDenied(await req(extension+'/pdf/'+key+'/content?ticket='+ticket),'signed PDF ticket');
  await assertDenied(await req(extension+'/pdf/'+key+'/content?ticket='+ticket,undefined,{},'HEAD'),'signed PDF HEAD');
  assert.deepEqual(await snapshot(),before);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_device_session WHERE user_id=?').bind(newcomer.id).first()).n,1);
  assert.equal((await req(extension+'/account/refresh',{client_id:client,refresh_token:randomToken(),next_access_token:randomToken(),next_refresh_token:randomToken()})).status,400);
  assert.equal((await req(extension+'/account/me')).status,401);
  // Removing or altering the admission mode cannot undo the durable gate.
  delete env.ORNA_ADMISSION_MODE;
  await assertDenied(await req(product+'/settings',undefined,web),'missing mode');
  env.ORNA_ADMISSION_MODE='invalid';
  await assertDenied(await req(product+'/settings',undefined,web),'invalid mode');
  env.ORNA_ADMISSION_MODE='open';
  await assertDenied(await req(product+'/settings',undefined,web),'open still requires activation');
  assert.equal((await req(product+'/admission/v1/activate',{},web)).status,200);
  assert.equal((await req(product+'/settings',undefined,web)).status,200);
  assert.equal(await db.prepare('SELECT 1 FROM orna_trials WHERE user_id=?').bind(newcomer.id).first(),null);
  assert.equal((await req(extension+'/account/me',undefined,device)).status,200);
  // Logout must be possible irrespective of product admission.
  const unactivated=await register('logout@example.test','198.51.100.13');
  const logoutToken=randomToken();
  await db.prepare('INSERT INTO extension_session(token_hash,client_id,session_id,expires_at) VALUES (?,?,?,?)').bind(await digest(logoutToken),client,unactivated.sessionId,Date.now()+3600000).run();
  assert.equal((await req(extension+'/account/logout',{}, {authorization:'Bearer '+logoutToken})).status,200);
  assert.equal(await db.prepare('SELECT 1 FROM extension_session WHERE token_hash=?').bind(await digest(logoutToken)).first(),null);
  assert.equal((await req('/api/auth/sign-out',{}, {cookie:unactivated.cookie})).status,200);
 }finally{globalThis.fetch=originalFetch;await mf.dispose();}
});

test('membership readiness only tolerates a completely absent unconfigured legacy schema',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'readiness'},compatibilityDate:'2026-11-28'}));
 try{
  const db=await mf.getD1Database('AUTH_DB'),env={AUTH_DB:db};
  assert.equal(await ornaProductAccessAllowed(env,'any'),true);
  await assert.rejects(ornaProductAccessAllowed({...env,ORNA_ADMISSION_MODE:'waitlist'},'any'));
  await db.prepare('CREATE TABLE orna_membership_cutover(id INTEGER PRIMARY KEY)').run();
  await assert.rejects(ornaProductAccessAllowed(env,'any'));
  await db.prepare('CREATE TABLE orna_memberships(user_id TEXT PRIMARY KEY)').run();
  assert.equal(await ornaProductAccessAllowed(env,'any'),true);
  await db.prepare('INSERT INTO orna_membership_cutover VALUES(1)').run();
  assert.equal(await ornaProductAccessAllowed(env,'any'),false);
  await db.prepare("INSERT INTO orna_memberships VALUES('any')").run();
  assert.equal(await ornaProductAccessAllowed(env,'any'),true);
  await assert.rejects(ornaProductAccessAllowed({AUTH_DB:{prepare(){throw Error('database unavailable');}}},'any'));
 }finally{await mf.dispose();}
});
