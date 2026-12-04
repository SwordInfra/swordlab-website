import test from 'node:test';
import assert from 'node:assert/strict';
import { plans, resolveEntitlements, commercializationEnabled, cloudEntitlementsEnabled, isCommercialRoute } from '../src/products/orna/billing.mjs';

const now = 1_800_000_000_000;
const trial = { started_at: now - 1000, ends_at: now - 1000 + 7 * 86400000 };
const paid = { plan: 'plus', status: 'active', period_start_at: now-1000, period_end_at: now+1000, cancel_at_period_end: 0, updated_at: now-1000 };

test('plan catalog is authoritative, immutable and explicit about decimal GB', () => {
  assert.deepEqual(Object.keys(plans), ['free', 'plus', 'pro']);
  assert.deepEqual(Object.values(plans).map(p => p.monthly_price_usd_cents), [0, 500, 1000]);
  assert.deepEqual(Object.values(plans).map(p => p.limits.synced_records), [0, 1000, null]);
  assert.deepEqual(Object.values(plans).map(p => p.limits.storage_bytes), [0, 20_000_000_000, 100_000_000_000]);
  assert.deepEqual(Object.values(plans).map(p => p.limits.devices), [0, 3, 10]);
  for (const plan of Object.values(plans)) {
    assert.equal(plan.limits.local_records, null);
    assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.capabilities) && Object.isFrozen(plan.limits));
  }
  assert.equal(plans.free.capabilities.cloud_sync, false);
  assert.equal(plans.plus.capabilities.online_pdf_storage, true);
  for(const [id,plan] of Object.entries(plans)){
    assert.equal(plan.capabilities.local_pdf_progress_sync,id!=='free');
    assert.equal(plan.capabilities.local_pdf_storage,id==='pro');
    assert.equal(plan.capabilities.local_pdf_sync,id==='pro','legacy file storage alias');
  }
});

test('strict opt-in gate and guarded path families, including direct HTML routes', () => {
  for (const value of [undefined, null, false, true, 'TRUE', '1', 'yes', 'false', ' true ']) {
    assert.equal(commercializationEnabled({ORNA_COMMERCIALIZATION_ENABLED:value}), false);
  }
  assert.equal(commercializationEnabled({ORNA_COMMERCIALIZATION_ENABLED:'true'}), true);
  assert.equal(cloudEntitlementsEnabled({}),false);
  assert.equal(cloudEntitlementsEnabled({ORNA_CLOUD_ENTITLEMENTS_ENABLED:'true'}),true);
  assert.equal(cloudEntitlementsEnabled({ORNA_COMMERCIALIZATION_ENABLED:'true'}),true);
  assert.equal(cloudEntitlementsEnabled({ORNA_CLOUD_ENTITLEMENTS_ENABLED:true}),false);
  assert.equal(commercializationEnabled({ORNA_CLOUD_ENTITLEMENTS_ENABLED:'true'}),false);
  for (const path of [
    '/products/orna/pricing', '/products/orna/pricing/', '/products/orna/pricing/index.html',
    '/console/orna/subscription/', '/console/orna/devices/index.html',
    '/api/products/orna/billing/v1/entitlements', '/api/orna/v1/billing/entitlements',
    '/api/orna/v1/billing/trial', '/api/products/orna/billing', '/products/orna/%70ricing/',
    '//products/orna/pricing/', '/products/orna/%2e/pricing/'
  ]) assert.equal(isCommercialRoute(path), true, path);
  for (const path of ['/products/orna/', '/products/orna/download/', '/api/orna/v1/settings', '/api/products/orna/settings', '/api/orna/v1/library/push', '/products/orna/pricing-not-a-route', '//']) {
    assert.equal(isCommercialRoute(path), false, path);
  }
});

test('subscription and trial resolution uses server time and half-open intervals', () => {
  const resolve=(subscription=null, trialState=null, time=now)=>resolveEntitlements(subscription,trialState,time);
  assert.equal(resolve().effective_plan,'free');
  assert.equal(resolve().source,'free');
  assert.equal(resolve(paid).effective_plan,'plus');
  assert.equal(resolve({...paid,plan:'pro'}).effective_plan,'pro');
  assert.equal(resolve(paid,null,paid.period_end_at).effective_plan,'free');
  assert.equal(resolve(paid,null,paid.period_start_at-1).effective_plan,'free');
  assert.equal(resolve(paid,null,paid.period_start_at).effective_plan,'plus');
  assert.equal(resolve({...paid,cancel_at_period_end:1}).effective_plan,'plus');
  for (const status of ['past_due','canceled','pending']) assert.equal(resolve({...paid,status}).effective_plan,'free');
  assert.equal(resolve(null,trial).effective_plan,'pro');
  assert.equal(resolve(null,trial).source,'trial');
  assert.equal(resolve(null,trial,trial.ends_at).effective_plan,'free');
  assert.equal(resolve(null,trial,trial.started_at-1).effective_plan,'free');
  assert.equal(resolve(paid,trial).source,'subscription');
  assert.equal(resolve(paid,trial).effective_plan,'plus');
  assert.equal(resolve({...paid,status:'canceled'},trial).source,'trial');
  assert.equal(resolve(null,trial).trial.status,'active');
  assert.equal(resolve(null,trial,trial.ends_at).trial.status,'expired');
  assert.equal(resolve().trial.status,'not_started');
  assert.equal(resolve().subscription,null);
  assert.equal(resolve(paid).subscription.cancel_at_period_end,false);
  assert.equal(resolve(paid).schema_version,1);
  assert.equal(resolve(paid).server_time_ms,now);
  assert.deepEqual(resolve(paid).entitlements,plans.plus);
});

test('malformed data fails closed rather than granting any plan', () => {
  for (const row of [{...paid,plan:'free'}, {...paid,plan:'unknown'}, {...paid,status:'unknown'}, {...paid,period_end_at:paid.period_start_at}, {...paid,period_start_at:'123'}, {...paid,cancel_at_period_end:2}, {...paid,updated_at:-1}]) {
    assert.throws(()=>resolveEntitlements(row,null,now));
  }
  for (const row of [{...trial,ends_at:trial.ends_at+1}, {...trial,started_at:'123'}, {started_at:0,ends_at:0}]) {
    assert.throws(()=>resolveEntitlements(null,row,now));
  }
  assert.throws(()=>resolveEntitlements(null,null,NaN));
});
