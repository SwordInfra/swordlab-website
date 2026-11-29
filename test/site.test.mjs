import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
const read = path => readFile(new URL('../public/'+path, import.meta.url), 'utf8');
test('home and permanent product route share the current landing design', async () => {
  const home = await read('index.html');
  const product = await read('products/weblibrary/index.html');
  assert.equal(product, home.replace('https://swordlab.dev/"', 'https://swordlab.dev/products/weblibrary/"').replace('SwordLab - Software, designed with humanity', 'WebReader - SwordLab').replace('SwordLab creates software designed with humanity. Discover our products, starting with WebReader.', 'WebReader by SwordLab. Collect webpages and PDFs, organize your reading, and return to the ideas that matter.'));
  assert.match(home, /<title>SwordLab - Software, designed with humanity<\/title>/);
  assert.match(product, /<title>WebReader - SwordLab<\/title>/);
  assert.match(home, /aria-controls="product-list"/);
  assert.match(home, /href="\/products\/weblibrary\/"/);
  assert.match(home, /Cloud sync is planned, not yet available/);
  assert.match(home, /Store links will be added when available/);
  assert.doesNotMatch(home, /WebLibrary/);
  assert.doesNotMatch(product, /WebLibrary/);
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
  assert.match(policy, /WebReader offers no cloud synchronization/);
  assert.match(policy, /WebReader 不提供云端同步/);
  assert.match(policy, /mailto:dj@swordlab.dev/);
  assert.match(policy, /An optional SwordLab account/);
  assert.match(policy, /可选的 SwordLab 账号/);
  assert.match(policy, /For account deletion/);
});

test('both landing and policy pages load the shared theme initializer', async () => {
  for (const page of ['index.html','products/weblibrary/index.html','privacy/index.html']) {
    const html=await read(page);
    assert.match(html, /<script src="\/assets\/theme.js"><\/script>/);
    assert.match(html, /class="theme-toggle"/);
  }
});

test('Cloudflare config supports branch Preview builds', async () => {
  const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.ok(config.previews && typeof config.previews === 'object' && !Array.isArray(config.previews), 'wrangler preview requires a previews configuration block');
  assert.equal(config.assets.directory, './public');
});

test('product landing presents three pillars with three benefits each and explicit sync status', async () => {
  const html = await read('index.html');
  for (const id of ['features', 'privacy-first', 'cross-device']) {
    const start = html.indexOf('id="'+id+'"');
    assert.ok(start >= 0, id);
    const section = html.slice(start, html.indexOf('</section>', start));
    assert.equal([...section.matchAll(/class="benefit-card"/g)].length, 3, id);
    const header = section.slice(section.indexOf('class="pillar-heading"'), section.indexOf('class="benefit-grid"'));
    assert.equal([...header.matchAll(/<p(?:\s|>)/g)].length, 1, "Only the eyebrow belongs in the pillar header: "+id);
    assert.equal([...section.matchAll(/class="benefit-visual/g)].length, 3, id);
    if (id === 'privacy-first') {
      assert.match(section, /Google Drive/);
      assert.match(section, /Evernote/);
      assert.match(section, /Planned/);
      assert.match(section, /Planned · cloud sync/);
      assert.match(section, /WebReader Cloud/);
      assert.match(section, /Your cloud\. Your choice\./);
      assert.match(section, /local by default|stays in your browser by default/i);
      assert.doesNotMatch(section, /never stored on SwordLab servers/);
    }
    if (id === 'cross-device') {
      assert.match(section, /Planned/);
      assert.match(section, /All devices\. <em>Same page\.<\/em>/);
      assert.doesNotMatch(section, /New device/);
    }
  }
});

test('landing slogans are short English phrases without explicit line breaks', async () => {
  const html = await read('index.html');
  const headings = [...html.matchAll(/<h[123]\b[^>]*>(.*?)<\/h[123]>/gs)];
  assert.equal(headings.length, 14);
  for (const [, heading] of headings) {
    assert.doesNotMatch(heading, /<br\b|[\u3400-\u9fff]/i);
    assert.ok(heading.replace(/<[^>]+>/g, '').length <= 29, heading);
  }
});
