import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest,randomToken,issueCode,extensionPrincipalByScope} from '../src/shared/auth/extension.mjs';

test('online leases atomically admit logins, expire, renew, and release on revocation',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'leases'},compatibilityDate:'2026-10-26'}));
 try{
  const db=await mf.getD1Database('AUTH_DB'),now=Date.now(),id='a'.repeat(32),expires=new Date(now+3600000).toISOString();
  const migrate=async name=>{
    const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
    for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  };
  for(const name of ['0001_auth','0002_extension','0004_orna_settings','0012_orna_device_sessions','0013_orna_billing','0014_orna_payment_reconciliation','0021_orna_cloud_retention','0034_orna_cloud_datasets','0035_orna_retention_deadline','0023_orna_paddle_live_management','0025_orna_admin_grants','0029_orna_online_leases'])await migrate(name);
  const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:id,BETTER_AUTH_SECRET:'s'.repeat(48)};
  for(const user of ['a','b','free']){
    await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
    await db.prepare('INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
    if(user!=='free')await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'plus','active',?,?,0,?)").bind(user,now-1000,now+3600000,now).run();
  }
  const req=(op,token,body,ip='203.0.113.24')=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/account/'+op,{method:body===undefined?'GET':'POST',headers:{'cf-connecting-ip':ip,'user-agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/158.0.0.0 Edg/158.0.0.0',...(token?{authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)}),env,{});
  const login=async (user,version=2)=>{
   const verifier=randomToken(),redirect_uri='https://'+id+'.chromiumapp.org/swordlab';
   const auth={client_id:id,redirect_uri,state:randomToken(),code_challenge:await digest(verifier),code_challenge_method:'S256'};
   const code=new URL(await issueCode(db,auth,user,id)).searchParams.get('code');
   return req('token',null,{client_id:id,redirect_uri,code,code_verifier:verifier,session_version:version});
  };
  const ok=async r=>{assert.equal(r.status,200,await r.clone().text());return r.json();};
  const count=async user=>(await db.prepare('SELECT COUNT(*) AS n FROM orna_device_session WHERE user_id=? AND lease_expires_at>?').bind(user,Date.now()).first()).n;
  // Previously persisted credentials without a lease must compete for a slot.
  const pre={access_token:randomToken(),device_id:crypto.randomUUID()};
  await db.prepare('INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(pre.device_id,'a',id,await digest(randomToken()),await digest(pre.access_token),now+3600000,now).run();
  const attempts=await Promise.all(Array.from({length:5},()=>login('a')));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,200,200,409,409]);
  const logged=await Promise.all(attempts.filter(r=>r.ok).map(r=>r.json()));
  for(const r of attempts.filter(r=>!r.ok))assert.equal((await r.json()).error,'device_limit_reached');
  assert.equal(await count('a'),3);
  assert.equal((await req('me',pre.access_token)).status,409,'unleased session cannot bypass full quota');
  const free=await ok(await login('free'));
  assert.equal((await login('free')).status,409);
  assert.equal(await count('free'),1);
  const other=await ok(await login('b'));
  assert.equal(await count('b'),1);
  assert.equal((await login('b',1)).status,409,'legacy login cannot bypass admission');
  const {listOnlineSessions,removeOnlineSession}=await import('../src/products/orna/online-leases.mjs');
  const list=await listOnlineSessions(db,'a');
  assert.equal(list.limit,3);
  assert.equal(list.devices.length,3);
  assert.ok(list.devices.every(d=>d.browser==='edge'&&d.platform==='mac'&&d.ip==='203.0.113.24'));
  await ok(await req('heartbeat',logged[1].access_token,{},'2001:db8::1'));
  assert.equal((await listOnlineSessions(db,'a')).devices.find(d=>d.id===logged[1].device_id).ip,'2001:db8::1');
  await ok(await req('heartbeat',logged[1].access_token,{},'invalid, 1.2.3.4'));
  assert.equal((await listOnlineSessions(db,'a')).devices.find(d=>d.id===logged[1].device_id).ip,'2001:db8::1');
  assert.equal(await count('a'),3,'network changes never consume another slot');
  assert.ok(!JSON.stringify(list).includes(logged[0].access_token));
  assert.equal(await removeOnlineSession(db,'b',logged[0].device_id),false);
  assert.equal(await removeOnlineSession(db,'a',logged[0].device_id),true);
  assert.equal((await req('me',logged[0].access_token)).status,401);
  assert.equal(await extensionPrincipalByScope(db,'device:'+logged[0].device_id,id),null);
  assert.equal((await req('refresh',null,{client_id:id,refresh_token:logged[0].refresh_token,next_access_token:randomToken(),next_refresh_token:randomToken()})).status,400);
  assert.equal(await count('a'),2);
  assert.equal((await req('heartbeat',pre.access_token,{})).status,200);
  assert.equal(await count('a'),3);
  const before=(await db.prepare('SELECT lease_expires_at FROM orna_device_session WHERE id=?').bind(logged[1].device_id).first()).lease_expires_at;
  await db.prepare('UPDATE orna_device_session SET lease_expires_at=? WHERE id=?').bind(Date.now()-1,logged[1].device_id).run();
  assert.equal(await count('a'),2);
  assert.equal(await extensionPrincipalByScope(db,'device:'+logged[1].device_id,id,Date.now()),null);
  assert.equal((await login('a')).status,200);
  assert.equal((await req('heartbeat',logged[1].access_token,{})).status,409);
  assert.equal((await req('refresh',null,{client_id:id,refresh_token:logged[1].refresh_token,next_access_token:randomToken(),next_refresh_token:randomToken()})).status,409);
  assert.equal((await req('heartbeat',logged[2].access_token,{})).status,200);
  assert.ok((await db.prepare('SELECT lease_expires_at FROM orna_device_session WHERE id=?').bind(logged[2].device_id).first()).lease_expires_at>=before);
  await ok(await req('logout',logged[2].access_token,{}));
  assert.equal(await count('a'),2);
  assert.equal((await req('heartbeat',logged[1].access_token,{})).status,200);
  assert.equal(await count('a'),3);
  await db.prepare("UPDATE orna_subscriptions SET plan='pro' WHERE user_id='a'").run();
  const pro=await Promise.all(Array.from({length:8},()=>login('a')));
  assert.equal(pro.filter(r=>r.ok).length,7);
  assert.equal(await count('a'),10);
  await db.prepare("UPDATE orna_subscriptions SET plan='plus' WHERE user_id='a'").run();
  assert.equal((await listOnlineSessions(db,'a')).over_limit,true);
  assert.equal((await login('a')).status,409);
  assert.equal((await req('heartbeat',pre.access_token,{})).status,200,'existing live lease not silently evicted');
  assert.equal(await count('a'),10);
  env.ORNA_COMMERCIALIZATION_ENABLED='false';env.ORNA_CHECKOUT_ENABLED='false';
  assert.equal((await login('a')).status,409,'commercial switches cannot disable admission');
  assert.equal((await req('me',other.access_token)).status,200);
 }finally{await mf.dispose();}
});
