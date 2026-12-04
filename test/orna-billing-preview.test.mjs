import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { buildBillingPreview } from '../previews/orna-billing/build.mjs';

test('private design preview remains inert and separate from public Coming soon pages', async () => {
  const source = new URL('../public/', import.meta.url);
  const publicPricing=await readFile(new URL('products/orna/pricing/index.html',source),'utf8');
  assert.match(publicPricing, /disabled>Coming soon/);
  assert.doesNotMatch(publicPricing,/Illustrative usage|Design preview/);
  const out = await buildBillingPreview();
  try {
    const read = path => readFile(join(out, path), 'utf8');
    const pricing = await read('products/orna/pricing/index.html');
    for (const value of ['Free', 'Plus', 'Pro', '$5', '$10', '20 GB', '100 GB', '1,000', '3 connected devices', '10 connected devices', 'Local PDF cloud storage']) assert.ok(pricing.includes(value), value);
    assert.match(pricing, /noindex/);
    assert.equal((pricing.match(/class="nav-pricing"/g)||[]).length,1);
    assert.match(pricing, /<button[^>]*disabled[^>]*>Get Plus/);
    assert.match(await read('products/orna/download/index.html'), /7 days of Orna Pro, on us/);
    assert.match(await read('products/orna/download/index.html'), /id="crx-install"/);
    assert.match(await read('console/orna/subscription/index.html'), /Illustrative usage/);
    assert.match(await read('console/orna/index.html'), /\/console\/orna\/subscription\//);
    assert.doesNotMatch(await read('index.html'), /\/orna\/pricing\//);
  } finally { await rm(out, {recursive:true, force:true}); }
});
