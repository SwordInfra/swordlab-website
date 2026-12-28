import test from 'node:test';
import assert from 'node:assert/strict';
import {consoleFixture} from './console-fixture.mjs';

test('console GETs reuse schema validation, still checking the caller on each request',async t=>{
  const f=await consoleFixture();
  t.after(()=>f.dispose());
  const get=(route,cookie)=>f.measure('/api/products/orna/'+route,0,cookie);
  const first=await f.measure('/api/auth/get-session');
  assert.equal(first.status,200);
  assert.ok(first.schema>0);
  assert.equal(first.body.user.id,f.id);
  assert.equal(first.body.user.emailVerified,true);
  assert.equal((await f.measure('/api/auth/get-session',0,'')).body,null);
  const second=await get('settings');
  assert.equal(second.status,200);
  assert.equal(second.schema,0);
  assert.ok(second.calls===2,second.calls);
  assert.equal(second.body.user_id,f.id);
  assert.equal(second.body.capabilities.cloud_sync,true);
  await f.db.prepare('DELETE FROM orna_trials WHERE user_id=?').bind(f.id).run();
  assert.equal((await get('settings')).body.capabilities.cloud_sync,false);
  const now=Date.now();
  await f.db.prepare("INSERT INTO orna_admin_grants VALUES (?,'plus',?,?,'fixture')").bind(f.id,now-1000,now+60000).run();
  const plus=await get('settings');
  assert.equal(plus.body.capabilities.cloud_sync,true);
  assert.equal(plus.body.capabilities.local_pdf_storage,false);
  assert.equal((await get('devices','')).status,401);
  const devices=await get('devices');
  assert.equal(devices.schema,0);
  assert.equal(devices.calls,2);
  await f.db.prepare('UPDATE user SET emailVerified=0 WHERE id=?').bind(f.id).run();
  assert.equal((await get('devices')).status,401);
  await f.db.prepare('UPDATE user SET emailVerified=1 WHERE id=?').bind(f.id).run();
  assert.equal((await get('devices')).status,200);
  await f.db.prepare('DELETE FROM session WHERE userId=?').bind(f.id).run();
  assert.equal((await get('devices')).status,401);
});

test('console timings and membership are scoped to verified reads, with no authorization reused',async t=>{
  const f=await consoleFixture();
  t.after(()=>f.dispose());
  const read=path=>f.measure('/api/products/orna/'+path);
  await f.measure('/api/auth/get-session');
  const gated=['settings','billing/v1/cloud-usage','translation/config','devices','billing/v1/trial','storage-auth/v1/connections'];
  for(const path of [...gated,'data/v1/clear']){
    const r=await read(path);
    assert.equal(r.status,200,path);
    assert.equal(r.calls,2,path);
    assert.match(r.timing,/^auth;dur=\d+, d1;dur=\d+, app;dur=\d+, total;dur=\d+$/);
  }
  await f.db.prepare('DELETE FROM orna_memberships WHERE user_id=?').bind(f.id).run();
  for(const path of gated){
    const r=await read(path);
    assert.equal(r.status,403,path);
    assert.equal(r.body.error,'orna_activation_required');
    assert.equal(r.timing,null);
  }
  assert.equal((await read('data/v1/clear')).status,200);
});
