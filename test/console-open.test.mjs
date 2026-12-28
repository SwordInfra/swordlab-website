import test from 'node:test';
import assert from 'node:assert/strict';
import {consoleFixture} from './console-fixture.mjs';

const open='/api/products/orna/console/v1/open/';
const cases={
  devices:['devices','retain/v1/initialize'],
  cloud:['settings','billing/v1/cloud-usage','retain/v1/initialize'],
  subscription:['billing/v1/trial','retain/v1/initialize'],
  authorizations:['storage-auth/v1/connections'],
  reading:['translation/config'],
  data:['data/v1/clear']
};
test('even a cold page uses one verified owner batch, only public response fields',async t=>{
  const f=await consoleFixture();
  t.after(()=>f.dispose());
  for(const [page,apis] of Object.entries(cases)){
    const r=await f.measure(open+page);
    assert.equal(r.status,200,page);
    assert.equal(r.calls,1,page);
    assert.equal(r.schema,0);
    assert.equal(r.cache,'no-store');
    assert.match(r.timing,/snapshot;dur=\d+.*total;dur=\d+/);
    assert.deepEqual(r.body.user,{id:f.id,name:'Reader',emailVerified:true});
    assert.deepEqual(Object.keys(r.body.reads).sort(),[...apis].sort());
    assert.doesNotMatch(JSON.stringify(r.body),/"(?:session|sessionId|email|api_key|encrypted_config|password|token)":/);
    for(const op of apis){
      if(op==='retain/v1/initialize'){assert.deepEqual(r.body.reads[op],{initialize:null});continue;}
      const expected=await f.measure('/api/products/orna/'+op);
      const actual=r.body.reads[op];
      if(op==='billing/v1/trial')actual.server_time_ms=expected.body.server_time_ms;
      assert.deepEqual(actual,expected.body,op);
    }
  }
});
test('no caller-selected keys, revoked identity, stale membership or payment writes',async t=>{
  const f=await consoleFixture();
  t.after(()=>f.dispose());
  assert.equal((await f.measure(open+'devices',0,'')).status,401);
  for(const path of ['unknown','reading/reveal','devices?user=someone','data/batch']){
    assert.notEqual((await f.measure(open+path)).status,200);
  }
  assert.equal((await f.measure(open+'devices')).status,200);
  await f.db.prepare('DELETE FROM orna_memberships WHERE user_id=?').bind(f.id).run();
  for(const page of Object.keys(cases)){
    const r=await f.measure(open+page);
    assert.equal(r.status,page==='data'?200:403,page);
    if(page!=='data')assert.equal(r.body.reads,undefined);
  }
  await f.db.prepare('UPDATE user SET emailVerified=0 WHERE id=?').bind(f.id).run();
  assert.equal((await f.measure(open+'data')).status,401);
  await f.db.prepare('UPDATE user SET emailVerified=1 WHERE id=?').bind(f.id).run();
  assert.equal((await f.measure(open+'data')).status,200);
  await f.db.prepare('DELETE FROM session WHERE userId=?').bind(f.id).run();
  assert.equal((await f.measure(open+'data')).status,401);
});

test('console HTML starts the read before presentation files and preserves checkout controls',async()=>{
  const {consoleDocument}=await import('../src/products/orna/console-asset.mjs');
  const {readFile}=await import('node:fs/promises');
  const {liveBillingPage}=await import('../src/products/orna/live-billing-ui.mjs');
  for(const view of Object.keys(cases)){
    const path='/console/orna/'+(view==='cloud'?'':view+'/');
    const original=await readFile('public'+path+'index.html','utf8');
    const html=consoleDocument(path,view==='subscription'?liveBillingPage(path,original,{checkout:true}):original);
    assert.equal(html.split('data-orna-open').length,2);
    assert.ok(html.includes(open+view));
    assert.equal(html.match(/rel="stylesheet"/g).length,1);
    assert.ok(html.indexOf('data-orna-open')<html.indexOf('src="/assets/orna-presentation.js"'));
    assert.ok(!html.includes('site-i18n-catalog.js'));
    if(view==='subscription')assert.ok(html.includes('data-checkout-enabled="true"'));
  }
});

test('subscription snapshot obeys the live checkout gate and matches the owner status',async t=>{
  const f=await consoleFixture({ORNA_CHECKOUT_ENABLED:'true',PADDLE_LIVE_API_KEY:'pdl_live_apikey_fixture',
    PADDLE_LIVE_CLIENT_TOKEN:'live_fixture',PADDLE_LIVE_PLUS_PRICE_ID:'pri_live_plus',
    PADDLE_LIVE_PRO_PRICE_ID:'pri_live_pro',PADDLE_LIVE_WEBHOOK_SECRET:'fixture-live-signing-secret'});
  t.after(()=>f.dispose());
  const r=await f.measure(open+'subscription');
  assert.equal(r.status,200);
  assert.equal(r.calls,1);
  const actual=r.body.reads['billing/v1/checkout'];
  assert.equal(actual.ready,true);
  const original=await f.measure('/api/products/orna/billing/v1/checkout');
  assert.deepEqual(actual,original.body);
  assert.doesNotMatch(JSON.stringify(r.body),/apikey_fixture|signing-secret/);
});

test('invalid signatures and expired sessions cannot disclose the speculative rows',async t=>{
  const f=await consoleFixture();
  t.after(()=>f.dispose());
  const {token}=await f.db.prepare('SELECT token FROM session WHERE userId=?').bind(f.id).first();
  const forged=await f.measure(open+'data',0,'__Secure-better-auth.session_token='+token+'.invalid');
  assert.equal(forged.status,401);
  assert.equal(forged.calls,0);
  await f.db.prepare("UPDATE session SET expiresAt='2000-01-01T00:00:00.000Z' WHERE userId=?").bind(f.id).run();
  const expired=await f.measure(open+'cloud');
  assert.equal(expired.status,401);
  assert.equal(expired.body.reads,undefined);
  assert.equal(expired.timing,null);
});

test('built documents start the correct API without an asset round trip and keep callbacks dynamic',async()=>{
  const {bundle}=await import('../scripts/build-console.mjs');
  const {builtConsole}=await import('../src/products/orna/console-asset.mjs');
  const origin='https://swordlab.dev';
  const env={AUTH_DB:{},BETTER_AUTH_SECRET:'x'.repeat(32)};
  for(const view of Object.keys(cases)){
    const url=new URL('/console/orna/'+(view==='cloud'?'':view+'/'),origin);
    const get=(u,dest='document')=>builtConsole(new Request(u,{headers:{'Sec-Fetch-Dest':dest}}),env,u,bundle);
    const response=get(url);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    const html=await response.text();
    assert.ok(html.indexOf(open+view)>0&&html.indexOf(open+view)<1024);
    assert.ok(html.includes('<style>')&&html.includes('SwordLabTranslations'));
    assert.doesNotMatch(html,/orna-presentation\.|data-checkout-enabled="true"/);
    assert.equal(html.match(/<script type="module" data-orna-views>/g)?.length,1,view);
    assert.doesNotMatch(html,/<link[^>]+rel="modulepreload"|<script[^>]+src="[^"]+\.m?js"/);
    const panel=await get(url,'empty').text();
    assert.ok(!panel.includes('data-orna-views'));
    assert.ok(panel.includes('orna-console.mjs')&&!panel.includes('SwordLabTranslations'));
    assert.equal(get(new URL('?return=1',url)),null);
    assert.equal(get(new URL(url.pathname,'https://other.invalid')),null);
  }
});

test('a changed session query falls back to verified ID and mismatched snapshots fail closed',async()=>{
  const {pageSnapshot}=await import('../src/products/orna/console-snapshot.mjs');
  const session={user:{id:'A'},session:{id:'s'}};
  const db={prepare:sql=>({bind:value=>({sql,value})}),batch:async statements=>[
    {results:[{id:'s',userId:'B'}]},...statements.slice(1)
  ]};
  const select=(db,id)=>[db.prepare('SELECT name FROM user WHERE id=?').bind(id)];
  const fallback=pageSnapshot(db,select,{});
  assert.equal(fallback.db.prepare('SELECT 1').bind(1).value,1);
  assert.equal((await fallback.rows(session)).length,1);
  const read=pageSnapshot(db,select,{});
  await read.db.prepare('select * from (select * from "session" where "session"."token" = ?) as "primary"').bind('fixture').all();
  await assert.rejects(read.rows(session),/owner_mismatch/);
});
