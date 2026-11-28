import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
const read = path => readFile(new URL('../public/'+path, import.meta.url), 'utf8');
test('home and permanent product route share the current landing design', async () => {
  const home = await read('index.html');
  const product = await read('products/weblibrary/index.html');
  assert.equal(product, home.replace('https://swordlab.dev/"', 'https://swordlab.dev/products/weblibrary/"'));
  assert.match(home, /aria-controls="product-list"/);
  assert.match(home, /href="\/products\/weblibrary\/"/);
  assert.match(home, /Cloud sync is planned, not yet available/);
  assert.match(home, /Store links will be added when available/);
});
test('internal links resolve and anchors exist', async () => {
  for (const page of ['index.html','products/weblibrary/index.html','privacy/index.html']) {
    const html = await read(page);
    for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (link.startsWith('/')) {
        const file = link.endsWith('/') ? link+'index.html' : link;
        await access(new URL('../public'+file, import.meta.url));
      } else if (link.startsWith('#')) {
        assert.ok(html.includes('id="'+link.slice(1)+'"'), link);
      }
    }
  }
});
test('published privacy content states current local-only behavior in both languages', async () => {
  const policy = await read('privacy/index.html');
  assert.match(policy, /WebLibrary offers no cloud synchronization/);
  assert.match(policy, /WebLibrary 不提供云端同步/);
  assert.match(policy, /mailto:dj@swordlab.dev/);
});
