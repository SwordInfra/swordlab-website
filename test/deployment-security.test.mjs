import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));

test('production Worker does not expose alternate workers.dev or version URLs', () => {
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.deepEqual(config.routes, [
    { pattern: 'swordlab.dev', custom_domain: true },
    { pattern: 'assets.swordlab.dev', custom_domain: true },
  ]);
});

test('branch Preview configuration has no production resource bindings or secrets', () => {
  // Keep branch previews resource-free until a separately reviewed, isolated
  // environment is provisioned. This does not validate dashboard overrides.
  assert.deepEqual(config.previews, {});
});

test('commercialization and cloud entitlements have no optional deployment switches',()=>{
  for(const name of ['ORNA_COMMERCIALIZATION_ENABLED','ORNA_CLOUD_ENTITLEMENTS_ENABLED'])assert.equal(Object.hasOwn(config.vars,name),false);
  assert.equal(config.vars.ORNA_CHECKOUT_ENABLED,'true');
});

test('cloud clearing requires no release switch', () => {
  assert.equal(Object.hasOwn(config.vars, 'ORNA_CLOUD_CLEAR_ENABLED'), false);
  const worker=readFileSync(new URL('../src/index.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /ORNA_CLOUD_CLEAR_ENABLED/);
});

test('dashboard-managed translation keyring survives deployment and is not committed', () => {
  assert.equal(config.keep_vars, true);
  assert.equal(Object.hasOwn(config.vars, 'ORNA_TRANSLATION_KEYRING'), false);
});
