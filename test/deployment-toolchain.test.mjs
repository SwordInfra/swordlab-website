import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('Workers deployments use an exact lockfile-pinned local Wrangler version', async () => {
  const read = async name => JSON.parse(await readFile(new URL('../'+name, import.meta.url), 'utf8'));
  const pkg = await read('package.json');
  const lock = await read('package-lock.json');
  const version = pkg.devDependencies?.wrangler;
  assert.match(version ?? '', /^\d+\.\d+\.\d+$/);
  assert.equal(lock.packages[''].devDependencies.wrangler, version);
  assert.equal(lock.packages['node_modules/wrangler'].version, version);
  assert.match(lock.packages['node_modules/wrangler'].integrity, /^sha512-/);
  assert.ok(lock.packages['node_modules/wrangler'].bin.wrangler);
});
