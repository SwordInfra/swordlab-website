import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest} from '../src/shared/auth/extension.mjs';

const origin='https://swordlab.dev';
const plugin='/api/orna/v1/billing/entitlements';
const web='/api/products/orna/billing/v1/entitlements';
const request=(path,token,method='GET',host=origin)=>new Request(host+path,{method,headers:token?{authorization:'Bearer '+token}:{}});
test('disabled gate blocks direct commercial routes before auth, assets or DB; existing routes still pass through',async()=>{
  const env={ASSETS:{fetch:async()=>new Response('existing page')},AUTH_DB:{prepare(){throw Error('must not read DB');}}};
  for (const p of [plugin,web,'/api/orna/v1/billing/trial','/products/orna/pricing/activate','/console/orna/subscription/manage','/console/orna/devices/revoke','/products/orna/%70ricing/']) {
    const response=await worker.fetch(request(p,'a'.repeat(43)),env,{});
    assert.equal(response.status,404,p);
    assert.equal(response.headers.get('cache-control'),'no-store');
  }
  assert.equal(await (await worker.fetch(request('/products/orna/download/'),env,{})).text(),'existing page');
});

test('authenticated billing API isolates accounts, validates migration and preserves legacy settings with gate OFF',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'billing-test'},compatibilityDate:'2026-10-26'}));
  try {
    const db=await mf.getD1Database('AUTH_DB');
    const migrate=async file=>{
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for (const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean)) await db.prepare(stmt).run();
    };
    for (const file of ['0001_auth.sql','0002_extension.sql','0004_orna_settings.sql','0006_orna_pdf_storage.sql','0007_orna_online_pdf_preference.sql','0043_orna_reader_preference.sql','0012_orna_device_sessions.sql','0013_orna_billing.sql','0014_orna_payment_reconciliation.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0035_orna_retention_deadline.sql','0023_orna_paddle_live_management.sql','0025_orna_admin_grants.sql','0029_orna_online_leases.sql']) await migrate(file);
    const now=Date.now(), expires=new Date(now+3600000).toISOString(), env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
    for (const user of ['a','b']) {
      await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
      await db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
      await seedDevice(db,user.repeat(43),env.ORNA_CRX_EXTENSION_ID,user,now+3600000);
    }
    await db.prepare("INSERT INTO orna_settings (user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs) VALUES ('a','orna_cloud',?,1,1)").bind(now).run();
    const fetch=(path,user='a',method='GET',host=origin)=>worker.fetch(request(path,user?user.repeat(43):null,method,host),env,{});
    const legacy=await (await fetch('/api/orna/v1/settings')).json();
    assert.equal(legacy.sync_local_pdfs,true);
    assert.equal(Object.hasOwn(legacy,'entitlement_limits'),false);
    assert.equal((await fetch(plugin)).status,404); // billing visibility remains disabled
    assert.deepEqual(await (await fetch('/api/orna/v1/settings')).json(),legacy);
    assert.equal((await fetch(plugin)).status,404);
    await db.prepare("INSERT INTO orna_subscriptions (user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES ('a','plus','active',?,?,0,?)").bind(now-1000,now+3600000,now).run();
    await db.prepare("INSERT INTO orna_trials (user_id,started_at,ends_at) VALUES ('b',?,?)").bind(now,now+604800000).run();
    await assert.rejects(db.prepare("INSERT INTO orna_trials (user_id,started_at,ends_at) VALUES ('b',?,?)").bind(now,now+604800000).run());
    await assert.rejects(db.prepare("UPDATE orna_trials SET ends_at=? WHERE user_id='b'").bind(now+1).run());
    await assert.rejects(db.prepare("UPDATE orna_subscriptions SET plan='free' WHERE user_id='a'").run());
    env.ORNA_COMMERCIALIZATION_ENABLED='true';
    assert.equal((await fetch(plugin,null)).status,401);
    assert.equal((await fetch(web)).status,401); // extension token is not web session
    assert.equal((await fetch(plugin,'a','POST')).status,405);
    assert.equal((await fetch(plugin,'a','GET','https://evil.example')).status,403);
    const a=await fetch(plugin+'?user_id=b');
    assert.equal(a.status,200,await a.clone().text());
    assert.equal(a.headers.get('cache-control'),'no-store');
    const body=await a.json();
    assert.equal(body.effective_plan,'plus');
    assert.equal(body.trial.status,'not_started');
    assert.equal(body.entitlements.limits.synced_records,1000);
    assert.equal(body.entitlements.capabilities.local_pdf_progress_sync,true);
    assert.equal(body.entitlements.capabilities.local_pdf_storage,false);
    const plusSettingsResponse=await fetch('/api/orna/v1/settings');
    assert.equal(plusSettingsResponse.status,200,await plusSettingsResponse.clone().text());
    const plusSettings=await plusSettingsResponse.json();
    assert.equal(plusSettings.local_pdf_progress_sync,true);
    assert.equal(plusSettings.reader_enabled,false);
    assert.equal(plusSettings.reader_entitled_until,now+3600000);
    assert.equal(plusSettings.reader_preference_updated_at,null);
    assert.equal(plusSettings.sync_local_pdfs,false);
    assert.deepEqual(plusSettings.entitlement_limits,{synced_records:1000,storage_bytes:20_000_000_000});
    assert.deepEqual(plusSettings.providers.filter(p=>p.available).map(p=>p.mode),['off','orna_cloud']);
    assert.equal((await (await fetch('/api/orna/v1/settings','b')).json()).local_pdf_progress_sync,false,'sync Off');
    await db.prepare("UPDATE orna_subscriptions SET plan='pro' WHERE user_id='a'").run();
    const upgraded=await (await fetch('/api/orna/v1/settings')).json();
    assert.equal(upgraded.updated_at,plusSettings.updated_at,'entitlements are independent of preference CAS');
    assert.equal(upgraded.sync_local_pdfs,true);
    assert.deepEqual(upgraded.entitlement_limits,{synced_records:null,storage_bytes:100_000_000_000});
    await db.prepare("UPDATE orna_subscriptions SET status='canceled' WHERE user_id='a'").run();
    const free=await (await fetch('/api/orna/v1/settings')).json();
    assert.equal(free.sync_mode,'off');
    assert.equal(free.reader_entitled_until,null);
    assert.deepEqual(free.entitlement_limits,{synced_records:0,storage_bytes:0});
    await db.prepare("UPDATE orna_subscriptions SET plan='plus',status='active' WHERE user_id='a'").run();
    await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES ('b','orna_cloud',?)").bind(now).run();
    const trialSettingsResponse=await fetch('/api/orna/v1/settings','b');
    assert.equal(trialSettingsResponse.status,200,await trialSettingsResponse.clone().text());
    const trialSettings=await trialSettingsResponse.json();
    assert.equal(trialSettings.local_pdf_progress_sync,true);
    assert.equal(trialSettings.sync_local_pdfs,false,'storage remains opt-in');
    assert.deepEqual(trialSettings.entitlement_limits,{synced_records:null,storage_bytes:100_000_000_000});
    const b=await (await fetch(plugin,'b')).json();
    assert.equal(b.effective_plan,'pro');
    assert.equal(b.source,'trial');
    assert.equal(b.subscription,null);
    // Persistent device credentials introduced by #105 must resolve the
    // same billing account, independently of the legacy web session.
    const deviceToken='d'.repeat(43);
    await db.prepare('INSERT INTO orna_device_session(id,user_id,client_id,refresh_hash,access_hash,access_expires_at,created_at) VALUES (?,?,?,?,?,?,?)')
      .bind('device-a','a',env.ORNA_CRX_EXTENSION_ID,await digest('r'.repeat(43)),await digest(deviceToken),now+3600000,now).run();
    const deviceFetch=()=>worker.fetch(request(plugin,deviceToken),env,{});
    const deviceResponse=await deviceFetch();
    assert.equal(deviceResponse.status,200);
    assert.equal((await deviceResponse.json()).effective_plan,'plus');
    await db.prepare('DELETE FROM orna_device_session WHERE id=?').bind('device-a').run();
    assert.equal((await deviceFetch()).status,401);

    await db.prepare("DELETE FROM user WHERE id='b'").run();
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_trials WHERE user_id='b'").first()).n,0);
    await db.prepare("DELETE FROM user WHERE id='a'").run();
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM orna_subscriptions WHERE user_id='a'").first()).n,0);
    env.ORNA_COMMERCIALIZATION_ENABLED='false';
    assert.equal((await fetch(plugin)).status,404);
  } finally {await mf.dispose();}
});

test('anonymous extension billing discovery follows the deployment gate, with no account or provider data',async()=>{
  const path='/api/products/orna/billing/v1/config';
  const env={AUTH_DB:{prepare(){assert.fail('discovery must not access D1');}},BETTER_AUTH_SECRET:'fixture-secret-at-least-32-bytes'};
  const fetch=(method='GET',host=origin)=>worker.fetch(request(path,undefined,method,host),env,{});
  assert.equal((await fetch()).status,404);
  env.ORNA_COMMERCIALIZATION_ENABLED='true';
  env.ORNA_CHECKOUT_ENABLED='false';
  const response=await fetch();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{enabled:true});
  assert.equal((await fetch('POST')).status,405);
  assert.equal((await fetch('GET','https://other.example')).status,403);
  env.ORNA_COMMERCIALIZATION_ENABLED='false';
  assert.equal((await fetch()).status,404);
});
