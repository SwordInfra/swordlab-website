import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import worker from '../src/index.mjs';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { digest } from '../src/shared/auth/extension.mjs';

test('D1 auth: register, verify, welcome, sign in, PKCE exchange, replay and logout',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'auth-test'},compatibilityDate:'2026-10-26'}));
  const origin='https://swordlab.dev', id='hmbfclcffagnfncehlkdmfmiocdnkkge', messages=[], tasks=[];
  const db=await mf.getD1Database('AUTH_DB');
  const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:id,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),TURNSTILE_SECRET_KEY:'test-only',TURNSTILE_SITE_KEY:'test-site',EMAIL:{send:async message=>{messages.push(message);}}};
  const ctx={waitUntil:task=>tasks.push(task)};
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    if(String(input).includes('challenges.cloudflare.com/turnstile/v0/siteverify')){
      const token=init.body.get('response');
      if(token==='bad-secret')return Response.json({success:false,'error-codes':['invalid-input-secret']},{status:400});
      if(token==='expired')return Response.json({success:false,'error-codes':['timeout-or-duplicate']});
      if(token==='invalid')return Response.json({success:false,'error-codes':['invalid-input-response']},{status:400});
      if(token==='outage')return new Response('unavailable',{status:503});
      return Response.json({success:true,hostname:token==='valid'?'swordlab.dev':'evil.test'});
    }
    return oldFetch(input,init);
  };
  try{
    for(const file of ['0001_auth.sql','0002_extension.sql','0003_orna_progress.sql','0004_orna_settings.sql','0005_orna_library.sql','0006_orna_pdf_storage.sql','0007_orna_online_pdf_preference.sql','0043_orna_reader_preference.sql','0008_orna_pdf_objects.sql','0009_orna_pdf_generation.sql','0010_orna_pdf_storage_usage.sql','0045_orna_pdf_provider_settings.sql','0011_orna_pdf_metadata.sql','0012_orna_device_sessions.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0015_orna_paddle_sandbox.sql','0016_orna_paddle_sandbox_management.sql','0017_orna_progress_operation_time.sql','0018_orna_paddle_sandbox_downgrade.sql','0019_orna_library_field_times.sql','0020_orna_paddle_sandbox_reconcile.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0035_orna_retention_deadline.sql','0022_orna_paddle_live_checkout.sql','0023_orna_paddle_live_management.sql','0024_orna_paddle_live_recovery.sql','0025_orna_admin_grants.sql','0026_orna_paddle_live_resume.sql','0027_orna_paddle_live_adjustments.sql','0028_orna_pdf_upload_reservations.sql','0029_orna_online_leases.sql','0042_orna_cloud_reset.sql','0052_orna_account_reading_reset.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(x=>x.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const request=(path,body,headers={})=>worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,'cf-connecting-ip':'198.51.100.10',...(body===undefined?{}:{'content-type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
    const credentials={email:'reader@example.test',password:'a-test-password-123'};
    for(const [token,status,code] of [
      ['wrong',400,'verification_failed'],
      ['invalid',400,'verification_failed'],
      ['expired',400,'verification_expired'],
      ['bad-secret',503,'verification_configuration_error'],
      ['outage',503,'verification_unavailable']
    ]){
      const denied=await request('/api/auth/sign-up/email',{name:'Reader',...credentials,turnstileToken:token});
      assert.equal(denied.status,status,token);
      assert.equal((await denied.json()).error,code,token);
    }
    assert.equal(messages.length,0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM user').first()).count,0);
    const send=env.EMAIL.send;
    delete env.EMAIL.send;
    const unavailable=await request('/api/auth/sign-up/email',{name:'Reader',...credentials,turnstileToken:'valid'});
    assert.equal(unavailable.status,503);
    assert.equal((await unavailable.json()).error,'registration_unavailable');
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM user').first()).count,0);
    const noSender=await request('/api/auth/send-verification-email',{email:credentials.email});
    assert.equal((await noSender.json()).error,'email_unavailable');
    env.EMAIL.send=async()=>{throw Object.assign(new Error('private recipient or verification URL'),{code:'EMAIL_TEMPORARY_FAILURE'});};
    const registration=await request('/api/auth/sign-up/email',{name:'Reader',...credentials,turnstileToken:'valid'});
    assert.equal(registration.status,503,await registration.clone().text());
    assert.equal((await registration.json()).error,'email_unavailable');
    assert.equal(messages.length,0);
    const unverified=await request('/api/auth/sign-in/email',credentials);
    assert.equal(unverified.status,403);
    assert.equal((await unverified.json()).code,'EMAIL_NOT_VERIFIED');
    const failedResend=await request('/api/auth/send-verification-email',{email:credentials.email});
    assert.equal(failedResend.status,503);
    assert.equal((await failedResend.json()).error,'email_unavailable');
    env.EMAIL.send=send;
    const resend=await request('/api/auth/send-verification-email',{email:credentials.email});
    assert.equal(resend.status,200);
    assert.equal(messages.length,1);
    assert.equal(messages[0].from.email,'accounts@swordlab.dev');
    const verification=messages[0].text.match(/https:\/\/[^\s]+/)[0];
    const verified=await worker.fetch(new Request(verification),env,ctx);
    assert.equal(verified.status,302,await verified.clone().text());
    await Promise.all(tasks);
    assert.equal(messages.filter(m=>m.subject==='Welcome to SwordLab').length,1);
    const replayVerification=await worker.fetch(new Request(verification),env,ctx);
    assert.equal(replayVerification.status,302);
    await Promise.all(tasks);
    assert.equal(messages.filter(m=>m.subject==='Welcome to SwordLab').length,1);
    const login=await request('/api/auth/sign-in/email',credentials);
    assert.equal(login.status,200,await login.clone().text());
    const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
    assert.match(login.headers.get('set-cookie'),/HttpOnly/i);
    const session=await request('/api/auth/get-session',undefined,{cookie});
    const billingPath='/api/products/orna/billing/v1/entitlements';
    const billing=await request(billingPath,undefined,{cookie});
    assert.equal(billing.status,200,await billing.clone().text());
    assert.equal((await billing.json()).effective_plan,'free');
    const freeEnable=await request('/api/products/orna/settings',{sync_mode:'orna_cloud'},{cookie});
    assert.equal(freeEnable.status,403);
    assert.equal((await freeEnable.json()).error,'cloud_sync_not_entitled');
    const freeConfig=await (await request('/api/products/orna/settings',undefined,{cookie})).json();
    assert.equal(freeConfig.sync_mode,'off');
    assert.deepEqual(freeConfig.providers.filter(p=>p.available).map(p=>p.mode),['off']);
    assert.equal((await request(billingPath)).status,401);
    const usagePath='/api/products/orna/billing/v1/usage';
    assert.equal((await request(usagePath)).status,401);
    assert.deepEqual(await (await request(usagePath+'?user_id=other',undefined,{cookie})).json(),{storage_bytes:0,synced_records:0,devices:0});
    const devicesPath='/api/products/orna/devices';
    const initialSession=await session.clone().json(),currentUser=initialSession.user.id;
    const deviceId=crypto.randomUUID(), deviceToken='d'.repeat(43), leaseNow=Date.now();
    await db.prepare('INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at,lease_expires_at,last_active_at,browser,platform) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(deviceId,currentUser,id,await digest('r'.repeat(43)),await digest(deviceToken),leaseNow+3600000,leaseNow,leaseNow+180000,leaseNow,'edge','mac').run();
    assert.equal((await request(devicesPath)).status,401);
    const deviceList=await (await request(devicesPath,undefined,{cookie})).json();
    assert.equal(deviceList.online,1);
    assert.equal(deviceList.limit,1);
    assert.equal(deviceList.devices[0].id,deviceId);
    assert.equal((await (await request(usagePath,undefined,{cookie})).json()).devices,1);
    assert.equal((await request(devicesPath,{device_id:deviceId},{cookie,origin:'https://evil.test'})).status,403);
    assert.equal((await request(devicesPath,{device_id:deviceId},{cookie})).status,200);
    assert.equal((await request('/api/orna/v1/account/me',undefined,{Authorization:'Bearer '+deviceToken})).status,401);
    assert.equal((await (await request(devicesPath,undefined,{cookie})).json()).online,0);
    const trialPath='/api/products/orna/billing/v1/trial';
    assert.equal((await request(trialPath)).status,401);
    const trialBefore=await request(trialPath,undefined,{cookie});
    assert.equal(trialBefore.status,200);
    assert.equal((await trialBefore.json()).eligible,false);
    assert.equal((await request(trialPath,{confirm:true},{cookie,origin:'https://evil.test'})).status,403);
    assert.equal((await request(trialPath,{confirm:true,user_id:'other'},{cookie})).status,400);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_trials').first()).n,0);
    const deniedTrial=await request(trialPath,{confirm:true},{cookie});
    assert.equal(deniedTrial.status,409);
    assert.equal((await deniedTrial.json()).reason,'automatic_trial_only');
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_trials').first()).n,0);
    const usage=await (await request('/api/products/orna/billing/v1/cloud-usage',undefined,{cookie})).json();
    assert.equal(usage.effective_plan,'free');
    assert.equal(usage.limits.storage_bytes,0);
    assert.equal(usage.retention.state,'unentitled');


    assert.equal((await session.json()).user.email,credentials.email);
    const profilePath='/api/auth/update-user';
    assert.equal((await request(profilePath,{name:'New Reader'})).status,401);
    assert.equal((await request(profilePath,{name:'New Reader'},{cookie,origin:'https://evil.test'})).status,403);
    for(const invalid of [{name:' '},{name:'x'.repeat(65)},{email:'other@example.test'},{id:'other',name:'Reader'},{image:'https://evil.test/avatar'},{image:'data:image/svg+xml;base64,PHN2Zz4='},{image:'data:image/jpeg;base64,AAAA'}]){
      assert.equal((await request(profilePath,invalid,{cookie})).status,400);
    }
    const avatar='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCFAVBN/9k=';
    assert.equal((await request(profilePath,{name:'  Updated Reader  '},{cookie})).status,200);
    assert.equal((await request(profilePath,{image:avatar},{cookie})).status,200);
    const updated=(await (await request('/api/auth/get-session',undefined,{cookie})).json()).user;
    assert.equal(updated.name,'Updated Reader');
    assert.equal(updated.image,avatar);
    assert.equal(updated.email,credentials.email);
    assert.equal((await request(profilePath,{image:null},{cookie})).status,200);
    assert.equal((await (await request('/api/auth/get-session',undefined,{cookie})).json()).user.image,null);
    assert.equal((await request(profilePath,{name:'Reader'},{cookie})).status,200);
    const redirect_uri='https://'+id+'.chromiumapp.org/swordlab',verifier='v'.repeat(43);
    const authorization={client_id:id,redirect_uri,state:'s'.repeat(43),code_challenge:await digest(verifier),code_challenge_method:'S256'};
    assert.equal((await request('/api/account/authorize',authorization)).status,401);
    assert.equal((await request('/api/account/authorize',authorization,{cookie,origin:'https://evil.test'})).status,403);
    // Unknown IDs cannot obtain a code even with a valid callback and web session.
    const foreignId='b'.repeat(32),foreignRedirect='https://'+foreignId+'.chromiumapp.org/swordlab';
    const foreign=await request('/api/account/authorize',{...authorization,client_id:foreignId,redirect_uri:foreignRedirect},{cookie});
    assert.equal(foreign.status,403);
    assert.equal((await foreign.json()).error,'unapproved_extension');
    const mismatched=await request('/api/account/authorize',{...authorization,client_id:'b'.repeat(32)},{cookie});
    assert.equal(mismatched.status,400);
    assert.equal((await mismatched.json()).error,'invalid_request');
    const malformed=await request('/api/account/authorize',{...authorization,redirect_uri:'https://evil.test/'},{cookie});
    assert.equal(malformed.status,400);
    assert.equal((await malformed.json()).error,'invalid_request');
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM extension_code').first()).count,0);
    const issue=await request('/api/account/authorize',authorization,{cookie});
    assert.equal(issue.status,200,await issue.clone().text());
    const callback=new URL((await issue.json()).redirect);
    assert.equal(callback.searchParams.get('state'),authorization.state);
    const payload={client_id:id,redirect_uri,code:callback.searchParams.get('code'),code_verifier:verifier,session_version:2};
    const tokenPath='/api/orna/v1/account/token';
    assert.equal((await request('/api/weblibrary/v1/account/token',payload)).status,404);
    assert.equal((await request('/api/weblibrary/v1/account/me')).status,404);
    assert.equal((await request('/api/weblibrary/v1/account/logout',{})).status,404);
    assert.equal((await request(tokenPath,{...payload,code_verifier:'w'.repeat(43)})).status,400);
    const otherId='b'.repeat(32);
    assert.equal((await request(tokenPath,{...payload,client_id:otherId,redirect_uri:'https://'+otherId+'.chromiumapp.org/swordlab'})).status,400);
    const exchange=await request(tokenPath,payload);
    assert.equal(exchange.status,200,await exchange.clone().text());
    const token=(await exchange.json()).access_token;
    assert.equal((await request(tokenPath,payload)).status,400);
    const header={authorization:'Bearer '+token};
    // A pre-existing valid code and session issued to a non-official ID must no longer work.
    const officialRow={session_id:initialSession.session.id};
    const foreignCode='f'.repeat(43),foreignToken='g'.repeat(43);
    await db.prepare('INSERT INTO extension_code VALUES (?,?,?,?,?,?)').bind(await digest(foreignCode),foreignId,foreignRedirect,authorization.code_challenge,officialRow.session_id,Date.now()+60000).run();
    assert.equal((await request(tokenPath,{client_id:foreignId,redirect_uri:foreignRedirect,code:foreignCode,code_verifier:verifier})).status,400);
    await db.prepare('INSERT INTO extension_session VALUES (?,?,?,?)').bind(await digest(foreignToken),foreignId,officialRow.session_id,Date.now()+60000).run();
    const foreignHeader={authorization:'Bearer '+foreignToken};
    for(const path of ['/api/orna/v1/account/me','/api/orna/v1/settings'])assert.equal((await request(path,undefined,foreignHeader)).status,401);
    for(const path of ['/api/orna/v1/library/list','/api/orna/v1/progress/pull'])assert.equal((await request(path,{},foreignHeader)).status,401);
    await db.prepare('DELETE FROM extension_session WHERE token_hash=?').bind(await digest(foreignToken)).run();
    await db.prepare('DELETE FROM extension_code WHERE code_hash=?').bind(await digest(foreignCode)).run();
    const me=await request('/api/orna/v1/account/me',undefined,header);
    assert.equal(me.status,200,await me.clone().text());
    assert.equal((await me.json()).user.email,credentials.email);
    const webSettings='/api/products/orna/settings', pluginSettings='/api/orna/v1/settings';
    assert.equal((await request(webSettings)).status,401);
    assert.equal((await request(pluginSettings,undefined,{cookie})).status,401);
    assert.equal((await request(webSettings,undefined,header)).status,401);
    assert.equal((await (await request(webSettings,undefined,{cookie})).json()).sync_mode,'off');
    const flags=({sync_local_pdfs,store_online_pdfs})=>({sync_local_pdfs,store_online_pdfs});
    assert.deepEqual(flags(await (await request(webSettings,undefined,{cookie})).json()),{sync_local_pdfs:false,store_online_pdfs:false});
    for(const invalid of [{sync_mode:'orna_cloud',sync_local_pdfs:true},{sync_mode:'orna_cloud',sync_local_pdfs:'true',store_online_pdfs:false},{sync_mode:'off',sync_local_pdfs:true,store_online_pdfs:true,extra:true}]){
      assert.equal((await request(webSettings,invalid,{cookie})).status,400);
    }

    assert.equal((await (await request(pluginSettings,undefined,header)).json()).sync_mode,'off');
    assert.equal((await request(webSettings,{sync_mode:'google_drive'},{cookie})).status,400);
    assert.equal((await request(webSettings,{sync_mode:'evernote'},{cookie})).status,400);
    assert.equal((await request(webSettings,{sync_mode:'orna_cloud'},{cookie,origin:'https://evil.test'})).status,403);
    assert.equal((await request(webSettings,{sync_mode:'orna_cloud',user_id:'other'},{cookie})).status,400);
    const entitlementNow=Date.now();
    await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'pro','active',?,?,0,?)").bind(currentUser,entitlementNow-1000,entitlementNow+3600000,entitlementNow).run();
    const initialSettings=await (await request(pluginSettings,undefined,header)).json();
    const apiSettings={sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:true,online_pdf_preference:'source',expected_updated_at:initialSettings.updated_at};
    const apiWrite=await request(pluginSettings,apiSettings,header);
    assert.equal(apiWrite.status,200);
    const apiSaved=await apiWrite.json();
    assert.equal(apiSaved.user_id,initialSettings.user_id);
    assert.equal(apiSaved.store_online_pdfs,true);
    assert.equal(apiSaved.sync_local_pdfs,false);
    assert.equal(apiSaved.pdf_storage_provider,'orna_cloud');
    const choose={...apiSettings,expected_updated_at:apiSaved.updated_at,pdf_storage_provider:'dropbox'};
    assert.equal((await request(pluginSettings,choose,header)).status,409);
    assert.equal((await request(pluginSettings,{...choose,pdf_storage_provider:'google_drive'},header)).status,409);
    const afterRejected=await (await request(pluginSettings,undefined,header)).json();
    assert.equal(afterRejected.updated_at,apiSaved.updated_at);
    assert.equal(afterRejected.pdf_storage_provider,'orna_cloud');

    assert.ok(Number.isSafeInteger(apiSaved.updated_at));
    const {capabilities,...webSaved}=await (await request(webSettings,undefined,{cookie})).json();
    const {entitlement_limits,...pluginSaved}=apiSaved;
    assert.deepEqual(webSaved,pluginSaved);
    assert.equal(capabilities.local_pdf_storage,true);
    assert.equal(entitlement_limits.storage_bytes,100_000_000_000);
    assert.equal((await request(pluginSettings,apiSettings)).status,401);
    assert.equal((await request(pluginSettings,apiSettings,{cookie})).status,401);
    assert.equal((await request(pluginSettings,{...apiSettings,user_id:'other'},header)).status,400);
    assert.equal((await request(pluginSettings,{...apiSettings,online_pdf_preference:'bad'},header)).status,400);
    assert.equal((await request(pluginSettings,{sync_mode:'orna_cloud'},header)).status,400);
    assert.equal((await request(pluginSettings,apiSettings,header)).status,409);
    assert.equal((await request(webSettings,{sync_mode:'orna_cloud'},{cookie})).status,200);
    assert.equal((await (await request(pluginSettings,undefined,header)).json()).sync_mode,'orna_cloud');
    assert.equal((await request(webSettings,{sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:false},{cookie})).status,200);
    assert.deepEqual(flags(await (await request(pluginSettings,undefined,header)).json()),{sync_local_pdfs:true,store_online_pdfs:false});
    assert.equal((await request(webSettings,{sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:true},{cookie})).status,200);
    assert.deepEqual(flags(await (await request(pluginSettings,undefined,header)).json()),{sync_local_pdfs:false,store_online_pdfs:true});
    const prefs=await (await request(pluginSettings,undefined,header)).json();
    assert.equal(prefs.online_pdf_preference,'source');
    assert.equal((await request(webSettings,{sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:true,online_pdf_preference:'bad',expected_updated_at:prefs.updated_at},{cookie})).status,400);
    assert.equal((await request(pluginSettings,{sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:true,online_pdf_preference:'cloud',expected_updated_at:prefs.updated_at},header)).status,200);
    assert.equal((await (await request(pluginSettings,undefined,header)).json()).online_pdf_preference,'cloud');

    const pauseUser=(await db.prepare('SELECT id FROM user WHERE email=?').bind(credentials.email).first()).id;
    const isolated='pause-isolation-user';
    await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').bind(isolated,'Isolation','isolation@example.test',1,1,1).run();
    for(const id of [pauseUser,isolated]){
      await db.prepare('INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id,'b'.repeat(43),7,1,crypto.randomUUID(),crypto.randomUUID(),123456).run();
      await db.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at,sequence) VALUES (?,1,1,1)').bind(id).run();
      await db.prepare('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id,'b'.repeat(43),'{}',1,1,crypto.randomUUID(),123456).run();
    }
    const countRows=async(id,table)=>(await db.prepare('SELECT COUNT(*) AS n FROM '+table+' WHERE user_id=?').bind(id).first()).n;
    const before=await (await request(webSettings,undefined,{cookie})).json();
    assert.equal((await request(webSettings,{sync_mode:'off'},{cookie})).status,409);
    assert.equal((await request(webSettings,{sync_mode:'off',confirm_disable:true,expected_updated_at:before.updated_at-1},{cookie})).status,409);
    for(const table of ['orna_progress','orna_library','orna_library_state'])assert.equal(await countRows(pauseUser,table),1);
    assert.equal((await request(pluginSettings,{sync_mode:'off',expected_updated_at:before.updated_at},header)).status,400);
    assert.equal((await request(pluginSettings,{sync_mode:'off',confirm_disable:true,expected_updated_at:before.updated_at-1},header)).status,409);
    for(const table of ['orna_progress','orna_library','orna_library_state'])assert.equal(await countRows(pauseUser,table),1);
    const pauseTables=['orna_progress','orna_library','orna_library_state'];
    const snapshot=async()=>Promise.all(pauseTables.map(async table=>(await db.prepare('SELECT * FROM '+table+' WHERE user_id=?').bind(pauseUser).all()).results));
    const retained=await snapshot();
    const disable={sync_mode:'off',confirm_disable:true,expected_updated_at:before.updated_at};
    assert.equal((await request(webSettings,disable,{cookie})).status,200);
    // Another open settings tab must not silently re-enable sync after pause.
    assert.equal((await request(webSettings,{sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:true,expected_updated_at:before.updated_at},{cookie})).status,409);
    for(const table of ['orna_progress','orna_library','orna_library_state']){
      assert.equal(await countRows(pauseUser,table),1);
      assert.equal(await countRows(isolated,table),1);
    }
    assert.equal((await request(webSettings,{sync_mode:'orna_cloud'},{cookie})).status,200);
    assert.equal((await request(webSettings,disable,{cookie})).status,409);
    assert.equal((await (await request(pluginSettings,undefined,header)).json()).sync_mode,'orna_cloud');
    assert.deepEqual(await snapshot(),retained);
    const progress=await request('/api/orna/v1/progress/pull',{keys:['b'.repeat(43)]},header);
    assert.equal(progress.status,200);assert.equal((await progress.json()).records[0].page,7);
    const enabledAgain=await (await request(webSettings,undefined,{cookie})).json();
    assert.equal((await request(pluginSettings,{...disable,expected_updated_at:enabledAgain.updated_at},header)).status,200);
    assert.deepEqual(await snapshot(),retained);
    assert.equal((await request('/api/orna/v1/progress/pull',{keys:['b'.repeat(43)]},header)).status,409);
    assert.equal((await request('/api/orna/v1/library/list',{after:0},header)).status,409);
    // Remove only this test's synthetic fixtures before the independent admin fixture below.
    for(const table of pauseTables)await db.prepare('DELETE FROM '+table+' WHERE user_id=?').bind(pauseUser).run();
    await db.prepare('DELETE FROM user WHERE id=?').bind(isolated).run();
    const disabled=await (await request(pluginSettings,undefined,header)).json();
    assert.equal(disabled.sync_mode,'off');
    assert.deepEqual(flags(disabled),{sync_local_pdfs:false,store_online_pdfs:true});
    await db.prepare('DELETE FROM orna_subscriptions WHERE user_id=?').bind(currentUser).run();
    // The administrator is an Access identity, not a SwordLab user.
    const adminPath='/admin/api/orna/users';
    const adminId=(await db.prepare('SELECT id FROM user WHERE email=?').bind(credentials.email).first()).id;
    env.ASSETS={fetch:async()=>new Response('admin shell')};
    assert.equal((await request(adminPath)).status,503);
    env.ADMIN_ACCESS_TEAM_DOMAIN='https://test-team.cloudflareaccess.com';
    env.ADMIN_ACCESS_AUD='a'.repeat(64);
    const {publicKey,privateKey}=await generateKeyPair('RS256');
    const jwk={...await exportJWK(publicKey),kid:'test-key',alg:'RS256',use:'sig'};
    const previousFetch=globalThis.fetch;
    globalThis.fetch=async(input,init)=>{
      if(String(input)===env.ADMIN_ACCESS_TEAM_DOMAIN+'/cdn-cgi/access/certs')return Response.json({keys:[jwk]});
      return previousFetch(input,init);
    };
    const sign=(aud=env.ADMIN_ACCESS_AUD,issuer=env.ADMIN_ACCESS_TEAM_DOMAIN,expiration='5m',key=privateKey)=>new SignJWT({email:'admin@unregistered.test',type:'app'}).setProtectedHeader({alg:'RS256',kid:'test-key'}).setIssuer(issuer).setAudience(aud).setSubject('access-user').setIssuedAt().setExpirationTime(expiration).sign(key);
    const access={'cf-access-jwt-assertion':await sign()};
    assert.equal((await request(adminPath)).status,403);
    assert.equal((await request(adminPath,undefined,{cookie})).status,403);
    assert.equal((await request(adminPath,undefined,header)).status,403);
    assert.equal((await request('/admin/orna/',undefined,{'cf-access-authenticated-user-email':'admin@unregistered.test'})).status,403);
    assert.equal((await request('/admin/')).status,403);
    for(const token of ['fake',await sign('wrong-audience'),await sign(undefined,'https://evil.cloudflareaccess.com'),await sign(undefined,undefined,'-1m'),await sign(undefined,undefined,'5m',(await generateKeyPair('RS256')).privateKey)]){
      assert.equal((await request(adminPath,undefined,{'cf-access-jwt-assertion':token})).status,403);
    }
    assert.equal((await worker.fetch(new Request('https://preview.example.test'+adminPath,{headers:access}),env,ctx)).status,403);
    assert.equal((await request('/api/admin/orna/users',undefined,access)).status,404);
    assert.equal((await request(adminPath,{},access)).status,405);
    assert.equal((await request('/admin/',undefined,access)).status,302);
    assert.equal((await request('/admin/orna/',undefined,access)).status,200);
    assert.equal((await request('/admin/orna/',undefined,access)).headers.get('cache-control'),'no-store');
    const otherUser='other-test-user';
    await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').bind(otherUser,'Other <script>','other@example.test',0,Date.now(),Date.now()).run();
    await db.prepare('INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at) VALUES (?,?,?,?,?,?,?)').bind(adminId,'a'.repeat(43),5,1,crypto.randomUUID(),crypto.randomUUID(),123456).run();
    await db.prepare('INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES (?,?,?)').bind(otherUser,'orna_cloud',12345).run();
    // Six saved records (four webpages, one online PDF, one local PDF),
    // independent of progress rows. A category and a tombstone are not records.
    await db.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at,sequence) VALUES (?,1,100,8)').bind(adminId).run();
    const catalog=[
      ...Array.from({length:4},(_,i)=>({kind:'record',source:'web',url:'https://example.test/page/'+i,title:'Private web title'})),
      {kind:'record',source:'online_pdf',url:'https://example.test/book.pdf',title:'Private PDF title'},
      {kind:'record',source:'local_pdf',local_id:crypto.randomUUID(),title:'Private local title'},
      {kind:'category',id:crypto.randomUUID(),name:'Private category'},null
    ];
    for(const [i,payload] of catalog.entries()){
      await db.prepare('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES (?,?,?,?,?,?,?)').bind(adminId,String(i).padStart(43,'0'),payload===null?null:JSON.stringify(payload),1,i+1,crypto.randomUUID(),200000+i).run();
    }
    await db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at,committed) VALUES (?,?,?,?,0)').bind('private-object',adminId,String(4).padStart(43,'0'),123).run();
    await db.prepare('INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES (?,?,?,?)').bind(adminId,String(4).padStart(43,'0'),'private-object','Private PDF.pdf').run();
    await db.prepare('UPDATE orna_pdf_objects SET committed=1,size_bytes=? WHERE object_key=?').bind(1572864,'private-object').run();
    await db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at,committed) VALUES (?,?,?,?,0)').bind('pending-object',adminId,String(4).padStart(43,'0'),123).run();
    // A progress-only account must not inflate the reading library count.
    await db.prepare('INSERT INTO orna_progress(user_id,record_key,page,revision,device_id,mutation_id,updated_at) VALUES (?,?,?,?,?,?,?)').bind(otherUser,'b'.repeat(43),3,1,crypto.randomUUID(),crypto.randomUUID(),300000).run();
    const listResponse=await request(adminPath,undefined,access);
    assert.equal(listResponse.status,200);
    assert.equal(listResponse.headers.get('cache-control'),'no-store');
    const list=await listResponse.json();
    assert.equal(list.total,2);
    assert.ok(list.users.every(u=>!('updated_at' in u)&&!('sync_mode_updated_at' in u)));
    const stats=list.users.find(u=>u.id===adminId);
    assert.equal(stats.cloud_record_count,6);
    assert.equal(stats.web_record_count,4);
    assert.equal(stats.online_pdf_record_count,1);
    assert.equal(stats.local_pdf_record_count,1);
    assert.equal(stats.progress_record_count,1);
    assert.equal(stats.cloud_storage_bytes,1572864);
    assert.equal(list.users.find(u=>u.id===otherUser).cloud_storage_bytes,0);
    assert.equal(stats.last_cloud_sync_at,200007);
    assert.equal(list.users.find(u=>u.id===otherUser).progress_record_count,1);
    assert.equal(list.users.find(u=>u.id===otherUser).last_cloud_sync_at,300000);
    assert.equal(list.users.find(u=>u.id===adminId).sync_mode,'off');
    assert.equal(list.users.find(u=>u.id===otherUser).cloud_record_count,0);
    assert.equal(list.users.find(u=>u.id===otherUser).sync_mode,'orna_cloud');
    assert.equal((await (await request(adminPath+'?q=OTHER',undefined,access)).json()).total,1);
    assert.equal((await (await request(adminPath+'?q=%25',undefined,access)).json()).total,0);
    assert.equal((await (await request(adminPath+'?limit=1&page=2',undefined,access)).json()).users.length,1);
    assert.equal((await request(adminPath+'?limit=10000',undefined,access)).status,400);
    // Obsolete commercial preview routes stay retired, even for an
    // authenticated administrator. Paddle sandbox is independently protected.
    const preview='/admin/orna/preview/';
    const originalAssets=env.ASSETS;
    env.ASSETS={fetch:async()=>{throw Error('retired routes must not fall through to assets');}};
    try{
      for(const path of ['', 'pricing/', 'install/', 'subscription/', 'billing.css', 'usage', 'unknown/']){
        assert.equal((await request(preview+path,undefined,{cookie})).status,403);
        assert.equal((await request(preview+path,undefined,{'cf-access-authenticated-user-email':'admin@unregistered.test'})).status,403);
        const valid=await request(preview+path,undefined,{...access,cookie});
        assert.equal(valid.status,404,path);
        assert.match(valid.headers.get('cache-control'),/no-store/);
        assert.equal((await request(preview+path,{},access)).status,404,path);
      }
      assert.equal((await request(preview.slice(0,-1),undefined,access)).status,404);
      const sandbox=preview+'paddle/';
      assert.equal((await request(sandbox,undefined,{cookie})).status,403);
      assert.equal((await request(sandbox,undefined,access)).status,200);
      assert.equal((await request(sandbox+'status',undefined,access)).status,401);
      const sandboxStatus=await request(sandbox+'status',undefined,{...access,cookie});
      assert.equal(sandboxStatus.status,200);
      assert.equal((await sandboxStatus.json()).ready,false);
      assert.equal((await request(sandbox+'checkout',{plan:'plus'},{...access,cookie,origin:'https://evil.test'})).status,403);
      assert.equal((await request(sandbox+'checkout',{plan:'plus'},{...access,cookie})).status,503);
      assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_paddle_sandbox_checkout').first()).n,0);
      assert.equal((await request(preview+'pricing/',undefined,{'cf-access-jwt-assertion':await sign('wrong-audience')})).status,403);
    }finally{env.ASSETS=originalAssets;}
    const detail=await (await request(adminPath+'/'+encodeURIComponent(adminId),undefined,access)).json();
    assert.equal(detail.user.last_cloud_sync_at,200007);
    assert.equal(detail.user.cloud_record_count,6);
    assert.deepEqual(detail.user,stats);
    assert.ok(!JSON.stringify(detail).includes('Private'));
    assert.ok(!JSON.stringify(detail).includes('https://example.test'));
    assert.deepEqual(Object.keys(detail.user).sort(),['id','name','email','email_verified','created_at','sync_mode','cloud_record_count','web_record_count','online_pdf_record_count','local_pdf_record_count','progress_record_count','last_cloud_sync_at','cloud_storage_bytes','effective_plan','entitlement_source','admin_grant','subscription','trial'].sort());
    assert.equal((await request(adminPath+'/missing',undefined,access)).status,404);
    assert.equal((await request(adminPath+'/missing')).status,403);
    const grantPath=adminPath+'/'+encodeURIComponent(otherUser)+'/entitlement';
    const grantBody={plan:'pro',ends_at:Date.now()+86400000,reason:'integration test'};
    const grantRequest=(headers,body=grantBody)=>worker.fetch(new Request('https://swordlab.dev'+grantPath,{method:'PUT',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)}),env,{});
    assert.equal((await grantRequest({cookie,origin:'https://swordlab.dev'})).status,403);
    assert.equal((await grantRequest({...access,origin:'https://evil.test'})).status,403);
    const grantResult=await grantRequest({...access,origin:'https://swordlab.dev'});
    assert.equal(grantResult.status,200,await grantResult.clone().text());
    assert.equal((await grantResult.json()).entitlement.effective_plan,'pro');
    assert.equal((await db.prepare('SELECT actor FROM orna_admin_grant_audit WHERE user_id=?').bind(otherUser).first()).actor,'access-user');
    assert.equal((await grantRequest({...access,origin:'https://swordlab.dev'},{plan:'free',ends_at:null,reason:'revoke test'})).status,200);
    await db.prepare('DELETE FROM user WHERE id=?').bind(otherUser).run();
    const stored=await db.prepare('SELECT access_hash FROM orna_device_session').first();
    assert.equal(stored.access_hash,await digest(token));
    assert.equal((await request('/api/orna/v1/account/logout',{},header)).status,200);
    assert.equal((await request('/api/orna/v1/account/me',undefined,header)).status,401);
    const secondIssue=await request('/api/account/authorize',authorization,{cookie});
    const secondCode=new URL((await secondIssue.json()).redirect).searchParams.get('code');
    const secondExchange=await request(tokenPath,{...payload,code:secondCode});
    assert.equal(secondExchange.status,200);
    const secondToken=(await secondExchange.json()).access_token;
    assert.equal((await request('/api/auth/sign-out',{},{cookie})).status,200);
    assert.equal((await request('/api/orna/v1/account/me',undefined,{authorization:'Bearer '+secondToken})).status,200,'web sign-out does not revoke an independent device');
    const reset=await request('/api/auth/request-password-reset',{email:credentials.email});
    assert.equal(reset.status,200,await reset.clone().text());
    const resetMail=messages.find(m=>m.subject==='Reset your SwordLab password');
    assert.ok(resetMail);
    const resetLink=resetMail.text.match(/https:\/\/[^\s]+/)[0];
    const resetRedirect=await worker.fetch(new Request(resetLink),env,ctx);
    assert.equal(resetRedirect.status,302,await resetRedirect.clone().text());
    const resetToken=new URL(resetRedirect.headers.get('location'),origin).searchParams.get('token');
    assert.ok(resetToken);
    const newPassword='a-new-password-456';
    const changed=await request('/api/auth/reset-password',{token:resetToken,newPassword});
    assert.equal(changed.status,200,await changed.clone().text());
    assert.equal((await request('/api/orna/v1/account/me',undefined,{authorization:'Bearer '+secondToken})).status,401,'password reset revokes the device');
    assert.notEqual((await request('/api/auth/reset-password',{token:resetToken,newPassword:'another-password-456'})).status,200);
    assert.equal((await request('/api/auth/sign-in/email',{email:credentials.email,password:newPassword})).status,200);
    const passwordLogin=await request('/api/auth/sign-in/email',{email:credentials.email,password:newPassword});
    const passwordCookie=passwordLogin.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
    const passwordPath='/api/auth/change-password', finalPassword='a-final-password-789';
    assert.equal((await request(passwordPath,{currentPassword:newPassword,newPassword:finalPassword})).status,401);
    assert.equal((await request(passwordPath,{currentPassword:'wrong-password',newPassword:finalPassword},{cookie:passwordCookie})).status,400);
    assert.equal((await request(passwordPath,{currentPassword:newPassword,newPassword:'short'},{cookie:passwordCookie})).status,400);
    const passwordChange=await request(passwordPath,{currentPassword:newPassword,newPassword:finalPassword},{cookie:passwordCookie});
    assert.equal(passwordChange.status,200,await passwordChange.clone().text());
    assert.equal(await (await request('/api/auth/get-session',undefined,{cookie:passwordCookie})).json(),null);
    assert.notEqual((await request('/api/auth/sign-in/email',{email:credentials.email,password:newPassword})).status,200);
    assert.equal((await request('/api/auth/sign-in/email',{email:credentials.email,password:finalPassword})).status,200);
    // Apply the new-registration-only migration after exercising legacy accounts.
    const autoTrialSql=(await Promise.all(['0031_orna_automatic_trial.sql','0036_orna_trial_retention_deadline.sql','0037_orna_disable_retention_scheduling.sql'].map(file=>readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')))).join('\n').replace(/^--.*$/gm,'');
    for(const stmt of autoTrialSql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(x=>x.trim()).filter(Boolean))await db.prepare(stmt).run();
    const secondRegistration=await request('/api/auth/sign-up/email',{name:'Second Reader',email:'second@example.test',password:credentials.password,turnstileToken:'valid'});
    assert.equal(secondRegistration.status,200,await secondRegistration.clone().text());
    assert.equal(messages.at(-1).to,'second@example.test');
    const secondAccount=await db.prepare("SELECT id FROM user WHERE email='second@example.test'").first();
    assert.equal(await db.prepare('SELECT * FROM orna_trials WHERE user_id=?').bind(secondAccount.id).first(),null);
    const secondVerification=messages.at(-1).text.match(/https:\/\/[^\s]+/)[0];
    assert.equal((await worker.fetch(new Request(secondVerification),env,ctx)).status,302);
    const autoTrial=await db.prepare('SELECT * FROM orna_trials WHERE user_id=?').bind(secondAccount.id).first();
    assert.equal(autoTrial.ends_at-autoTrial.started_at,604800000);
    assert.equal(await db.prepare('SELECT * FROM orna_cloud_retention WHERE user_id=?').bind(secondAccount.id).first(),null);
    await Promise.all(tasks);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_trials').first()).n,1);

  }finally{globalThis.fetch=oldFetch;await mf.dispose();}
});
