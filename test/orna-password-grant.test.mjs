import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {hashPassword} from 'better-auth/crypto';
import worker from '../src/index.mjs';
import {seedDevice} from './device-session-fixture.mjs';

test('password grant keeps admission and versioned library consent separate',async t=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){}}',
    d1Databases:{AUTH_DB:'grant'},compatibilityDate:'2026-10-26'}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('AUTH_DB');
  for(const file of ['0001_auth','0002_extension','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage',
    '0007_orna_online_pdf_preference','0008_orna_pdf_objects','0012_orna_device_sessions','0013_orna_billing',
    '0014_orna_payment_reconciliation','0023_orna_paddle_live_management','0025_orna_admin_grants',
    '0028_orna_pdf_upload_reservations','0029_orna_online_leases','0031_orna_automatic_trial',
    '0037_orna_disable_retention_scheduling','0038_account_waitlist','0039_orna_memberships','0040_orna_product_waitlist',
    '0042_orna_cloud_reset','0045_orna_pdf_provider_settings','0052_orna_account_reading_reset']){
    const sql=(await readFile(new URL('../migrations/auth/'+file+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
    for(const statement of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))
      await db.prepare(statement).run();
  }
  const env={AUTH_DB:db,ORNA_ADMISSION_MODE:'waitlist',BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
  const now=Date.now(),iso=new Date(now).toISOString(),password=crypto.randomUUID(),hash=await hashPassword(password);
  const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
  const first=(sql,...args)=>db.prepare(sql).bind(...args).first();
  await run('INSERT INTO orna_membership_cutover VALUES (1,1)');
  async function user(id,verified=1){
    const email=id+'@example.org';
    await run('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)',id,'Reader',email,verified,iso,iso);
    await run("INSERT INTO account(id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES (?,?,'credential',?,?,?,?)",id,id,id,hash,iso,iso);
    return async(input={},headers={})=>{
      const response=await worker.fetch(new Request('https://swordlab.dev/api/orna/v1/account/token',{
        method:'POST',headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.'+id,...headers},
        body:JSON.stringify({client_id:'orna-ios-v1',grant_type:'password',email,password,platform:'ios',...input})
      }),env,{waitUntil(){}});
      assert.equal(response.headers.get('set-cookie'),null);
      assert.equal(await first('SELECT id FROM session WHERE userId=?',id),null);
      return {status:response.status,...await response.json()};
    };
  }
  const activate={action:'activate'},enable={action:'enable_sync',reset_version:0,settings_updated_at:0};
  const needsSync={status:409,error:'sync_mode_inactive',trial_active:true,reset_version:0,settings_updated_at:0};

  await t.test('no implicit admission, no leaked consent state, no chained actions',async()=>{
    const login=await user('11',0);
    for(const invalid of [{action:null},{action:'activate_and_enable'},{...activate,reset_version:0},
      {...enable,settings_updated_at:null},{...enable,reset_version:'0'},{action:'enable_sync'},
      {...enable,sync_local_pdfs:true},{...enable,reset_version:-1},{...enable,settings_updated_at:2**53}])
      assert.deepEqual(await login(invalid),{status:400,error:'invalid_request'});
    assert.deepEqual(await login(activate),{status:403,error:'email_not_verified'});
    await run("UPDATE user SET emailVerified=1 WHERE id='11'");
    assert.deepEqual(await login({...activate,password:'wrong password'}),{status:401,error:'invalid_credentials'});
    assert.deepEqual(await login(),{status:403,error:'orna_activation_required'});
    assert.deepEqual(await login(enable),{status:403,error:'orna_activation_required'});
    assert.deepEqual(await login(activate),{status:403,error:'orna_invitation_required'});
    await run("INSERT INTO orna_waitlist(id,email,requested_at) VALUES ('wait','11@example.org',?)",now);
    assert.deepEqual(await login(activate),{status:403,error:'orna_invitation_pending'});
    await run("UPDATE orna_waitlist SET approved_at=1,delivery='sent',expires_at=2");
    assert.deepEqual(await login(activate),{status:403,error:'orna_invitation_expired'});
    await run("UPDATE orna_waitlist SET expires_at=?,revoked_at=3",now+3600000);
    assert.deepEqual(await login(activate),{status:403,error:'orna_invitation_revoked'});
    assert.equal(await first("SELECT 1 FROM orna_memberships WHERE user_id='11'"),null);
    assert.equal(await first('SELECT 1 FROM orna_trials'),null);
  });

  await t.test('invited activation consumes once, trial and cloud library consent need separate actions',async()=>{
    const login=await user('12');
    await run("INSERT INTO orna_waitlist(id,email,requested_at,approved_at,delivery,expires_at) VALUES ('active','12@example.org',1,2,'sent',?)",now+3600000);
    assert.deepEqual(await login(enable),{status:403,error:'orna_activation_required'});
    assert.deepEqual(await login(activate),needsSync);
    const trial=await first("SELECT * FROM orna_trials WHERE user_id='12'");
    assert.equal(trial.ends_at-trial.started_at,604800000);
    assert.equal((await first("SELECT consumed_by FROM orna_waitlist WHERE id='active'")).consumed_by,'12');
    assert.deepEqual(await login(activate),needsSync);
    assert.deepEqual(await login(),needsSync);
    assert.deepEqual(await first("SELECT * FROM orna_trials WHERE user_id='12'"),trial);
    for(const table of ['orna_settings','orna_library_state','orna_device_session'])
      assert.equal(await first("SELECT 1 FROM "+table+" WHERE user_id='12'"),null);
    const grant=await login(enable);
    assert.equal(grant.status,200,grant.error);
    assert.equal(grant.plan,'pro');assert.equal(grant.reset_version,0);
    assert.equal(grant.user.id,'12');assert.ok(grant.access_token&&grant.refresh_token);
    assert.deepEqual(await first("SELECT sync_mode,sync_local_pdfs,store_online_pdfs FROM orna_settings WHERE user_id='12'"),
      {sync_mode:'orna_cloud',sync_local_pdfs:0,store_online_pdfs:0});
    assert.deepEqual(await first("SELECT consent_version,sequence FROM orna_library_state WHERE user_id='12'"),{consent_version:1,sequence:0});
    assert.deepEqual(await login(enable),{status:409,error:'sync_mode_confirmation_required'});
    assert.equal((await login()).status,200);
  });

  await t.test('open mode keeps a subscription, local PDF options and device limits intact',async()=>{
    env.ORNA_ADMISSION_MODE='open';
    const login=await user('13');
    await run("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES ('13','plus','active',?,?,0,?)",now-1000,now+3600000,now);
    await run("INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference,pdf_storage_provider) VALUES ('13','orna_cloud',4,1,1,'cloud','google_drive')");
    assert.deepEqual(await login(activate),{status:403,error:'library_consent_required',trial_active:false,reset_version:0,settings_updated_at:4});
    assert.equal(await first("SELECT 1 FROM orna_trials WHERE user_id='13'"),null);
    await run("UPDATE orna_settings SET sync_mode='off',updated_at=5 WHERE user_id='13'");
    assert.deepEqual(await login({...enable,settings_updated_at:4}),{status:409,error:'sync_mode_confirmation_required'});
    const accept={...enable,settings_updated_at:5};
    for(let i=0;i<3;i++)await seedDevice(db,crypto.randomUUID(),'a'.repeat(32),'13',now+3600000);
    assert.deepEqual(await login(accept),{status:409,error:'device_limit_reached'});
    await run("DELETE FROM orna_device_session WHERE user_id='13'");
    await run("UPDATE orna_subscriptions SET status='canceled' WHERE user_id='13'");
    assert.deepEqual(await login(accept),{status:403,error:'cloud_sync_not_entitled'});
    assert.equal((await first("SELECT sync_mode FROM orna_settings WHERE user_id='13'")).sync_mode,'off');
    assert.equal(await first("SELECT 1 FROM orna_library_state WHERE user_id='13'"),null);
    await run("UPDATE orna_subscriptions SET status='active' WHERE user_id='13'");
    assert.equal((await login(accept)).plan,'plus');
    assert.deepEqual(await first("SELECT sync_mode,sync_local_pdfs,store_online_pdfs,online_pdf_preference,pdf_storage_provider FROM orna_settings WHERE user_id='13'"),
      {sync_mode:'orna_cloud',sync_local_pdfs:1,store_online_pdfs:1,online_pdf_preference:'cloud',pdf_storage_provider:'google_drive'});
    assert.equal(await first('SELECT 1 FROM orna_pdf_objects'),null);
  });

  await t.test('stale reset, concurrent disable or a failed consent cannot issue a device or start sync',async()=>{
    env.ORNA_ADMISSION_MODE='open';
    const login=await user('14');
    await run("INSERT INTO orna_cloud_reset VALUES ('14',2,1,?)",now);
    assert.deepEqual(await login(activate),{status:409,error:'clear_in_progress'});
    assert.equal(await first("SELECT 1 FROM orna_memberships WHERE user_id='14'"),null);
    await run("UPDATE orna_cloud_reset SET clearing=0 WHERE user_id='14'");
    const accept={...enable,reset_version:3};
    const resetRequired={status:409,error:'reading_reset_required'};
    // Simulate another client writing after the grant preflight, before the
    // guarded batch. Use the real D1 transaction, including its reset trigger.
    async function race(sql,body=accept){
      let guarded=false,changed=false;
      env.AUTH_DB=new Proxy(db,{get(target,key){
        if(key==='prepare')return statement=>{
          if(statement.includes('INSERT INTO orna_reading_write_guard'))guarded=true;
          return db.prepare(statement);
        };
        if(key==='batch')return async statements=>{
          if(guarded&&!changed){changed=true;await run(sql);}
          return db.batch(statements);
        };
        const value=target[key];return typeof value==='function'?value.bind(target):value;
      }});
      try{
        const result=await login(body);
        assert.ok(changed);
        return result;
      }finally{env.AUTH_DB=db;}
    }
    assert.deepEqual(await race("UPDATE orna_cloud_reset SET reset_version=3 WHERE user_id='14'",activate),resetRequired);
    assert.equal(await first("SELECT 1 FROM orna_memberships WHERE user_id='14'"),null);
    assert.deepEqual(await login(activate),{...needsSync,reset_version:3});
    assert.deepEqual(await login(enable),resetRequired);
    assert.deepEqual(await login(accept,{'X-Orna-Reset-Version':'0'}),resetRequired);
    assert.deepEqual(await race("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES ('14','off',4)"),
      {status:409,error:'sync_mode_confirmation_required'});
    accept.settings_updated_at=4;
    assert.deepEqual(await race("UPDATE orna_cloud_reset SET reset_version=4 WHERE user_id='14'"),resetRequired);
    accept.reset_version=4;
    await run("CREATE TRIGGER deny_grant BEFORE INSERT ON orna_library_state BEGIN SELECT RAISE(ABORT,'test rollback'); END");
    assert.deepEqual(await login(accept),{status:503,error:'account_unavailable'});
    await run('DROP TRIGGER deny_grant');
    assert.equal((await first("SELECT sync_mode FROM orna_settings WHERE user_id='14'")).sync_mode,'off');
    for(const table of ['orna_library_state','orna_device_session'])
      assert.equal(await first("SELECT 1 FROM "+table+" WHERE user_id='14'"),null);
    assert.equal((await login(accept)).reset_version,4);
  });
});
