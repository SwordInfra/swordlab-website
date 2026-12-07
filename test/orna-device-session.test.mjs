import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest,randomToken,issueCode,exchangeCode,extensionPrincipal,extensionSessionScope,extensionPrincipalByScope} from '../src/shared/auth/extension.mjs';

test('persistent device sessions: legacy upgrade, rotation, offline recovery, revocation and account isolation',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'device'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),id='a'.repeat(32),now=Date.now(),expires=new Date(now+3600000).toISOString();
    for(const file of ['0001_auth.sql','0002_extension.sql','0012_orna_device_sessions.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0023_orna_paddle_live_management.sql','0025_orna_admin_grants.sql','0029_orna_online_leases.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const user of ['a','b']){
      await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
      await db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
      await db.prepare('INSERT INTO account (id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)').bind(user,user,'credential',user,'original',expires,expires).run();
      await db.prepare('INSERT INTO extension_session VALUES (?,?,?,?)').bind(await digest(user.repeat(43)),id,user,now+3600000).run();
    }
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:id,BETTER_AUTH_SECRET:'s'.repeat(48)};
    const req=(op,body,token)=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/account/'+op,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)}),env,{});
    const grant=()=>({client_id:id,next_refresh_token:randomToken(),next_access_token:randomToken()});
    const original='a'.repeat(43),upgrade=grant();
    const first=await req('upgrade',upgrade,original);
    assert.equal(first.status,200,await first.clone().text());
    const credentials=await first.json();
    assert.equal(credentials.access_token,upgrade.next_access_token);
    assert.equal(credentials.refresh_token,upgrade.next_refresh_token);
    assert.equal(credentials.user.id,'a');
    const scope=await extensionSessionScope(db,credentials.access_token,id);
    assert.equal(scope,'device:'+credentials.device_id);
    assert.equal((await req('me',undefined,original)).status,401);
    assert.deepEqual(await (await req('upgrade',upgrade,original)).json(),credentials);
    assert.equal((await req('upgrade',grant(),original)).status,400);
    // Web sign-out/session cleanup and a long offline interval do not revoke the device.
    await db.prepare('DELETE FROM session WHERE id=?').bind('a').run();
    await db.prepare('UPDATE orna_device_session SET access_expires_at=? WHERE id=?').bind(now-90*86400000,credentials.device_id).run();
    assert.equal((await req('me',undefined,credentials.access_token)).status,401);
    const renewal={...grant(),refresh_token:credentials.refresh_token};
    const two=await Promise.all([req('refresh',renewal),req('refresh',renewal)]);
    assert.equal(two[0].status,200,await two[0].clone().text());
    const renewed=await two[0].json();
    assert.deepEqual(await two[1].json(),renewed);
    assert.equal(renewed.device_id,credentials.device_id);
    assert.equal(renewed.user.id,'a');
    assert.equal((await req('refresh',{...grant(),refresh_token:credentials.refresh_token})).status,400);
    assert.equal((await req('refresh',{...renewal,client_id:'b'.repeat(32)})).status,400);
    assert.equal((await req('me',undefined,renewed.access_token)).status,200);
    assert.equal(await extensionSessionScope(db,renewed.access_token,id),scope);
    assert.equal((await extensionPrincipalByScope(db,scope,id)).id,'a');
    assert.equal(await extensionPrincipalByScope(db,scope,'b'.repeat(32)),null);
    const stored=await db.prepare('SELECT * FROM orna_device_session WHERE id=?').bind(credentials.device_id).first();
    assert.ok(!JSON.stringify(stored).includes(renewed.refresh_token));
    assert.ok(!JSON.stringify(stored).includes(renewed.access_token));
    assert.equal((await req('logout',{client_id:id,refresh_token:renewed.refresh_token})).status,200);
    assert.equal((await req('me',undefined,renewed.access_token)).status,401);
    assert.equal(await extensionPrincipalByScope(db,scope,id),null);
    assert.equal((await req('refresh',{...grant(),refresh_token:renewed.refresh_token})).status,400);
    // A second account obtains a persistent session directly through PKCE.
    const verifier='v'.repeat(43),redirect_uri='https://'+id+'.chromiumapp.org/swordlab';
    const auth={client_id:id,redirect_uri,state:'s'.repeat(43),code_challenge:await digest(verifier),code_challenge_method:'S256'};
    const code=new URL(await issueCode(db,auth,'b',id)).searchParams.get('code');
    const second=await exchangeCode(db,{client_id:id,redirect_uri,code,code_verifier:verifier,session_version:2},id);
    assert.equal(second.user.id,'b');
    assert.ok(second.refresh_token);
    assert.equal((await extensionPrincipal(db,second.access_token,id)).id,'b');
    await db.prepare('UPDATE account SET password=? WHERE userId=?').bind('changed','b').run();
    assert.equal(await extensionPrincipal(db,second.access_token,id),null);
    assert.equal((await req('refresh',{...grant(),refresh_token:second.refresh_token})).status,400);
    const expired='b'.repeat(43);
    await db.prepare('UPDATE extension_session SET expires_at=? WHERE token_hash=?').bind(now-1,await digest(expired)).run();
    assert.equal((await req('upgrade',grant(),expired)).status,400);
  }finally{await mf.dispose();}
});
