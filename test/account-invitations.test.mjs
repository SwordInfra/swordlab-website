import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';

test('invite-only signup enforces single-email redemption, preserves retries and existing users',async()=>{
 const {issueInvitation,revokeInvitation,claimInvitation,listInvitations}=await import('../src/shared/auth/invitations.mjs');
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'invitations'},compatibilityDate:'2026-11-28'}));
 const oldFetch=globalThis.fetch;
 const messages=[];
 try{
  const db=await mf.getD1Database('AUTH_DB');
  for(const file of ['0001_auth.sql','0013_orna_billing.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0025_orna_admin_grants.sql','0030_account_invitations.sql','0031_orna_automatic_trial.sql','0035_orna_retention_deadline.sql','0036_orna_trial_retention_deadline.sql','0037_orna_disable_retention_scheduling.sql','0032_account_test_invitations.sql']){
   const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(x=>x.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const origin='https://swordlab.dev',env={AUTH_DB:db,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),EMAIL:{send:async message=>messages.push(message)},ORNA_COMMERCIALIZATION_ENABLED:'true',TURNSTILE_SECRET_KEY:'test',TURNSTILE_SITE_KEY:'test',ACCOUNT_INVITE_ONLY:'true'};
  const tasks=[],ctx={waitUntil:p=>tasks.push(p)};
  globalThis.fetch=async(input,init)=>String(input).includes('challenges.cloudflare.com/turnstile/v0/siteverify')?Response.json(init.body.get('response')==='valid'?{success:true,hostname:'swordlab.dev'}:{success:false,'error-codes':['invalid-input-response']}):oldFetch(input,init);
  const request=(path,body)=>worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,'cf-connecting-ip':'198.51.100.10','content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
  const admin='/admin/api/account/invitations';
  env.ADMIN_ACCESS_TEAM_DOMAIN='https://invite-test.cloudflareaccess.com';
  env.ADMIN_ACCESS_AUD='a'.repeat(64);
  const {publicKey,privateKey}=await generateKeyPair('RS256');
  const jwk={...await exportJWK(publicKey),kid:'invites',alg:'RS256',use:'sig'};
  const previousFetch=globalThis.fetch;
  globalThis.fetch=async(input,init)=>String(input)===env.ADMIN_ACCESS_TEAM_DOMAIN+'/cdn-cgi/access/certs'?Response.json({keys:[jwk]}):previousFetch(input,init);
  const token=await new SignJWT({}).setProtectedHeader({alg:'RS256',kid:'invites'}).setIssuer(env.ADMIN_ACCESS_TEAM_DOMAIN).setAudience(env.ADMIN_ACCESS_AUD).setSubject('operator').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const adminRequest=(body,override={})=>worker.fetch(new Request(origin+admin,{method:body===undefined?'GET':'POST',headers:{origin,'content-type':'application/json','cf-access-jwt-assertion':token,...override},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
  assert.equal((await request(admin)).status,403);
  assert.equal((await adminRequest({days:7},{origin:'https://evil.test'})).status,403);
  assert.equal((await adminRequest({days:31})).status,400);
  const issued=await adminRequest({days:7});
  assert.equal(issued.status,201);
  const adminInvite=await issued.json();
  assert.equal((await adminRequest()).status,200);
  assert.ok(!JSON.stringify(await (await adminRequest()).json()).includes(adminInvite.code));
  assert.equal((await adminRequest({revoke:adminInvite.id})).status,200);
  assert.equal(await claimInvitation(db,adminInvite.code,'admin-test@example.test'),false);
  const signup=(email,inviteCode)=>request('/api/auth/sign-up/email',{name:'Reader',email,password:'invite-fixture-password-123',turnstileToken:'valid',...(inviteCode?{inviteCode}:{})});
  assert.equal((await (await request('/api/account/config')).json()).inviteRequired,true);
  assert.equal((await signup('missing@example.test')).status,403);
  assert.equal((await signup('invalid@example.test','WRONG')).status,403);
  const activeInvite=await adminRequest({days:7});
  assert.equal(activeInvite.status,201);
  const invitation=await activeInvite.json();
  assert.match(invitation.code,/^[A-Z2-9]{24}$/);
  assert.ok(!(JSON.stringify(await listInvitations(db)).includes(invitation.code)));
  const now=Date.now(),expires=now+1000;
  const race=await issueInvitation(db,'admin',7);
  const claims=await Promise.all([claimInvitation(db,race.code,'one@example.test',now),claimInvitation(db,race.code,'two@example.test',now)]);
  assert.equal(claims.filter(Boolean).length,1);
  const winner=claims[0]?'one@example.test':'two@example.test';
  assert.equal(await claimInvitation(db,race.code,winner.toUpperCase(),now+1),true);
  const expired=await issueInvitation(db,'admin',1,now-2*86400000);
  assert.equal(await claimInvitation(db,expired.code,'a@example.test',now),false);
  assert.equal((await adminRequest({test:true},{origin:'https://evil.test'})).status,403);
  assert.equal((await request(admin,{test:true})).status,403);
  for(const invalid of [{test:false},{test:'true'},{test:true,days:7},{test:true,max_uses:9}])
    assert.equal((await adminRequest(invalid)).status,400);
  const testResponse=await adminRequest({test:true});
  assert.equal(testResponse.status,201);
  const testInvite=await testResponse.json();
  assert.equal(testInvite.test,true);
  assert.equal(testInvite.expires_at,null);
  assert.equal(await claimInvitation(db,testInvite.code,'ci-one@example.test',now+365*86400000),true);
  assert.equal(await claimInvitation(db,testInvite.code,'ci-two@example.test',now+365*86400000),true);
  const testRow=(await listInvitations(db)).invitations.find(i=>i.id===testInvite.id);
  assert.equal(testRow.test,true);
  assert.equal(testRow.expires_at,null);
  assert.equal(testRow.status,'available');
  assert.equal(testRow.claimed_email,null);
  assert.ok(!JSON.stringify(await listInvitations(db)).includes(testInvite.code));
  const revoked=await issueInvitation(db,'admin',7);
  assert.equal(await revokeInvitation(db,revoked.id,'admin'),true);
  assert.equal(await claimInvitation(db,revoked.code,'a@example.test',now),false);
  const good=await signup('new@example.test',invitation.code);
  assert.equal(good.status,200,await good.clone().text());
  assert.equal((await signup('another@example.test',invitation.code)).status,403);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user").first()).n,1);
  // Do not seed the verified bit or trial: consume the actual message
  // generated by Better Auth through the ordinary Worker verification route.
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_trials').first()).n,0);
  assert.equal((await request('/api/auth/sign-in/email',{email:'new@example.test',password:'invite-fixture-password-123'})).status,403);
  const verificationMessages=messages.filter(m=>m.to==='new@example.test'&&m.subject==='Welcome to SwordLab — verify your email');
  assert.equal(verificationMessages.length,1);
  const link=verificationMessages[0].text.match(/https:\/\/[^\s]+/)[0];
  assert.equal(new URL(link).origin,origin);
  assert.equal(new URL(link).pathname,'/api/auth/verify-email');
  const verified=await worker.fetch(new Request(link),env,ctx);
  assert.equal(verified.status,302);
  await Promise.all(tasks);
  const user=await db.prepare('SELECT id,emailVerified FROM user WHERE email=?').bind('new@example.test').first();
  assert.equal(user.emailVerified,1);
  const trial=await db.prepare('SELECT started_at,ends_at FROM orna_trials WHERE user_id=?').bind(user.id).first();
  assert.equal(trial.ends_at-trial.started_at,604800000);
  assert.ok(trial.started_at<=Date.now()&&trial.started_at>Date.now()-30000);
  const replay=await worker.fetch(new Request(link),env,ctx);
  assert.equal(replay.status,302);
  await Promise.all(tasks);
  assert.deepEqual(await db.prepare('SELECT started_at,ends_at FROM orna_trials WHERE user_id=?').bind(user.id).first(),trial);
  assert.equal(messages.filter(m=>m.to==='new@example.test'&&m.subject==='Welcome to SwordLab').length,1);

  const signedIn=await request('/api/auth/sign-in/email',{email:'new@example.test',password:'invite-fixture-password-123'});
  assert.equal(signedIn.status,200);
  const cookie=signedIn.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
  const session=await worker.fetch(new Request(origin+'/api/auth/get-session',{headers:{cookie}}),env,ctx);
  assert.equal((await session.json()).user.emailVerified,true);
  const billing=await worker.fetch(new Request(origin+'/api/products/orna/billing/v1/entitlements',{headers:{cookie}}),env,ctx);
  assert.equal(billing.status,200);
  const entitlement=await billing.json();
  assert.equal(entitlement.effective_plan,'pro');
  assert.equal(entitlement.source,'trial');
  assert.equal(entitlement.trial.started_at,trial.started_at);
  assert.equal(entitlement.trial.ends_at,trial.ends_at);
  assert.equal(entitlement.subscription,null);
  assert.equal(entitlement.admin_grant,null);
  const used=(await (await adminRequest()).json()).invitations.find(i=>i.id===invitation.id);
  assert.equal(used.status,'used');
  assert.equal(used.claimed_email,'new@example.test');

  // Reuse the same invite for two independent, complete registrations.
  // Use distinct source IPs to avoid intentionally unrelated per-IP limits.
  for(const [index,email] of ['ci-one@example.test','ci-two@example.test'].entries()){
    const address='198.51.100.'+(20+index);
    const headers={origin,'cf-connecting-ip':address,'content-type':'application/json'};
    const call=(path,body,cookie)=>worker.fetch(new Request(origin+path,{
      method:body===undefined?'GET':'POST',
      headers:{...headers,...(cookie?{cookie}:{})},
      body:body===undefined?undefined:JSON.stringify(body)
    }),env,ctx);
    const credentials={email,password:'invite-fixture-password-123'};
    const registration={name:'Reader',...credentials,inviteCode:testInvite.code};
    assert.equal((await call('/api/auth/sign-up/email',{...registration,turnstileToken:'invalid'})).status,400);
    assert.equal((await call('/api/auth/sign-up/email',{...registration,turnstileToken:'valid'})).status,200);
    const account=await db.prepare('SELECT id,emailVerified FROM user WHERE email=?').bind(email).first();
    assert.equal(account.emailVerified,0);
    assert.equal(await db.prepare('SELECT * FROM orna_trials WHERE user_id=?').bind(account.id).first(),null);
    assert.equal((await call('/api/auth/sign-in/email',credentials)).status,403);
    const mail=messages.filter(m=>m.to===email&&m.subject==='Welcome to SwordLab — verify your email');
    assert.equal(mail.length,1);
    assert.equal(mail[0].from.email,'accounts@swordlab.dev');
    const verification=mail[0].text.match(/https:\/\/[^\s]+/)[0];
    assert.equal(new URL(verification).origin,origin);
    assert.equal(new URL(verification).pathname,'/api/auth/verify-email');
    const before=Date.now();
    assert.equal((await worker.fetch(new Request(verification),env,ctx)).status,302);
    await Promise.all(tasks);
    const signIn=await call('/api/auth/sign-in/email',credentials);
    assert.equal(signIn.status,200);
    const cookie=signIn.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
    const session=await (await call('/api/auth/get-session',undefined,cookie)).json();
    assert.equal(session.user.id,account.id);
    assert.equal(session.user.emailVerified,true);
    const result=await call('/api/products/orna/billing/v1/entitlements',undefined,cookie);
    assert.equal(result.status,200);
    const rights=await result.json();
    assert.equal(rights.effective_plan,'pro');
    assert.equal(rights.source,'trial');
    assert.equal(rights.subscription,null);
    assert.equal(rights.admin_grant,null);
    assert.ok(rights.trial.started_at>=before&&rights.trial.started_at<=Date.now());
    assert.equal(rights.trial.ends_at-rights.trial.started_at,604800000);
    assert.equal((await worker.fetch(new Request(verification),env,ctx)).status,302);
    await Promise.all(tasks);
    const repeated=await (await call('/api/products/orna/billing/v1/entitlements',undefined,cookie)).json();
    assert.deepEqual(repeated.trial,rights.trial);
    assert.equal(messages.filter(m=>m.to===email&&m.subject==='Welcome to SwordLab').length,1);
  }
  assert.equal((await adminRequest({revoke:testInvite.id})).status,200);
  assert.equal(await claimInvitation(db,testInvite.code,'ci-three@example.test'),false);
  assert.equal((await signup('ci-three@example.test',testInvite.code)).status,403);

  env.ACCOUNT_INVITE_ONLY='false';
  assert.equal((await (await request('/api/account/config')).json()).inviteRequired,false);
  assert.equal((await signup('public@example.test')).status,200);
  env.ACCOUNT_INVITE_ONLY='true';
  assert.equal((await request('/api/auth/sign-in/email',{email:'new@example.test',password:'invite-fixture-password-123'})).status,200);
  await Promise.all(tasks);
 }finally{globalThis.fetch=oldFetch;await mf.dispose();}
});
