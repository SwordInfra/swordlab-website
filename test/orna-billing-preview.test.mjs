import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildBillingPreview } from '../previews/orna-billing/build.mjs';

test('billing UI is explicitly preview-only; production pages and routes remain unchanged', async () => {
  const source = new URL('../public/', import.meta.url);
  for (const path of ['products/orna/index.html', 'products/orna/download/index.html', 'products/orna/documentation/index.html', 'console/orna/index.html']) {
    assert.doesNotMatch(await readFile(new URL(path, source), 'utf8'), /orna-billing|\/orna\/pricing\/|\/orna\/subscription\//);
  }
  await assert.rejects(access(new URL('products/orna/pricing/index.html', source)), {code:'ENOENT'});
  await assert.rejects(access(new URL('console/orna/subscription/index.html', source)), {code:'ENOENT'});
  const out = await buildBillingPreview();
  try {
    const read = path => readFile(join(out, path), 'utf8');
    const pricing = await read('products/orna/pricing/index.html');
    for (const value of ['Free', 'Plus', 'Pro', '$5', '$10', '20 GB', '100 GB', '1,000', '3 connected devices', '10 connected devices', 'Local PDF cloud storage']) assert.ok(pricing.includes(value), value);
    assert.match(pricing, /noindex/);
    assert.match(pricing, /<button[^>]*disabled[^>]*>Get Plus/);
    assert.match(await read('products/orna/download/index.html'), /7 days of Orna Pro, on us/);
    assert.match(await read('products/orna/download/index.html'), /id="crx-install"/);
    assert.match(await read('console/orna/subscription/index.html'), /Illustrative usage/);
    assert.match(await read('console/orna/index.html'), /\/console\/orna\/subscription\//);
    assert.doesNotMatch(await read('index.html'), /\/orna\/pricing\//);
  } finally { await rm(out, {recursive:true, force:true}); }
});
