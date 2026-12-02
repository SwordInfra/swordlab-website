import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
const read = path => readFile(new URL('../public/'+path, import.meta.url), 'utf8');
test('home and permanent product route share the current landing design', async () => {
  const home = await read('index.html');
  const product = await read('products/orna/index.html');
  assert.equal(product.replace(/^.*class="nav-(?:download|docs)".*\n/gm, ''), home.replace('class="primary" href="/products/orna/">Explore Orna', 'class="primary" href="#features">Explore Orna').replace('https://swordlab.dev/"', 'https://swordlab.dev/products/orna/"').replace('SwordLab - Software, designed with humanity', 'Orna - SwordLab').replace('SwordLab creates software designed with humanity. Discover our products, starting with Orna.', 'Orna by SwordLab. Collect webpages and PDFs, organize your reading, and return to the ideas that matter.'));
  assert.match(home, /<title>SwordLab - Software, designed with humanity<\/title>/);
  assert.match(product, /<title>Orna - SwordLab<\/title>/);
  await assert.rejects(access(new URL('../public/products/weblibrary/', import.meta.url)), {code:'ENOENT'});
  assert.match(home, /aria-controls="product-list"/);
  assert.match(home, /href="\/products\/orna\/"/);
  assert.match(home, /opt in to Orna Cloud/);
  assert.match(home, /Store links will be added when available/);
  assert.doesNotMatch(home, /WebLibrary|WebReader/);
  assert.match(home, /<h1 id="hero-title">A simple yet powerful <em>browser-native reader\.<\/em><\/h1>/);
  assert.match(home, /<p class="lede">Save webpages and PDFs\. Keep your progress\. Read on your terms\./);
  assert.doesNotMatch(product, /WebLibrary|WebReader/);
});
test('internal links resolve and anchors exist', async () => {
  for (const page of ['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html','privacy/index.html']) {
    const html = await read(page);
    for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (['/api/products/orna/download/macos','/api/products/orna/download/windows','/api/products/orna/download/macos-setup'].includes(link)) continue; // Covered by orna-download.test.mjs.
      if (link.startsWith('/')) {
        const file = link.endsWith('/') ? link+'index.html' : link;
        await access(new URL('../public'+file, import.meta.url));
      } else if (link.startsWith('#')) {
        assert.ok(html.includes('id="'+link.slice(1)+'"'), link);
      }
    }
  }
});
test('published privacy content states opt-in progress sync and privacy boundaries in both languages', async () => {
  const policy = await read('privacy/index.html');
  assert.match(policy, /Orna does not upload progress by default/);
  assert.match(policy, /Orna 默认不上传阅读进度/);
  assert.match(policy, /mailto:dj@swordlab.dev/);
  assert.match(policy, /An optional SwordLab account/);
  assert.match(policy, /可选的 SwordLab 账号/);
  assert.match(policy, /For account deletion/);
});

test('both landing and policy pages load the shared theme initializer', async () => {
  for (const page of ['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html','privacy/index.html']) {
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
      assert.match(section, /<img src="\/assets\/evernote.svg" width="24" height="24" alt=""><b>Evernote<\/b>/);
      assert.match(section, /planned/i);
      assert.match(section, /Orna Cloud available/);
      assert.match(section, /Orna Cloud/);
      assert.match(section, /Your cloud\. Your choice\./);
      assert.match(section, /local by default|stays in your browser by default/i);
      assert.doesNotMatch(section, /never stored on SwordLab servers/);
    }
    if (id === 'cross-device') {
      assert.match(section, /planned/i);
      assert.match(section, /All devices\. <em>Same page\.<\/em>/);
      assert.doesNotMatch(section, /New device/);
    }
  }
});

test('landing slogans remain concise without explicit line breaks', async () => {
  const html = await read('index.html');
  const headings = [...html.matchAll(/<h[123]\b[^>]*>(.*?)<\/h[123]>/gs)];
  assert.equal(headings.length, 15);
  for (const [, heading] of headings) {
    assert.doesNotMatch(heading, /<br\b|[\u3400-\u9fff]/i);
    assert.ok(heading.replace(/<[^>]+>/g, '').length <= (heading.includes('browser-native reader') ? 44 : 29), heading);
  }
});

test('Orna brand story explains the name and reading philosophy in the hero before product pillars', async () => {
  for (const page of ['index.html','products/orna/index.html']) {
    const html = await read(page);
    const start = html.indexOf('id="brand-story"');
    assert.ok(start > html.indexOf('id="hero-title"') && start < html.indexOf('id="features"'));
    assert.match(html.slice(start, html.indexOf('id="features"')), /<\/section>\s*<\/div>\s*<\/section>\s*<section\s*$/);
    const story = html.slice(start, html.indexOf('</section>', start));
    assert.match(story, /THE STORY BEHIND ORNA/);
    assert.match(story, /Every page\. <em>Remembered\.<\/em>/);
    assert.match(story, /Irish mythology/);
    assert.match(story, /legendary sword/);
    assert.match(story, /The Second Battle of Mag Tuired/);
    assert.match(story, /https:\/\/celt\.ucc\.ie\/published\/T300010\.html/);
    assert.match(story, /reading journey/);
  }
});

test('SwordLab uses the approved purple folded sword mark on every page', async () => {
  const svg = await read('assets/swordlab.svg');
  assert.match(svg, /<title>SwordLab<\/title>/);
  assert.match(svg, /id="swordRight"/);
  assert.match(svg, /id="upperFold"/);
  assert.doesNotMatch(svg, /<rect|<image/);
  for (const page of ['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html','privacy/index.html','account/index.html']) {
    const html = await read(page);
    assert.match(html, /rel="icon" href="\/assets\/swordlab.svg"/);
    assert.match(html, /class="wordmark"[^>]*><img src="\/assets\/swordlab.svg"/);
  }
  const css = await read('assets/site.css');
  assert.doesNotMatch(css, /\.wordmark img\s*\{[^}]*display:\s*none/);
});

test('studio wordmark and website share one violet palette in both themes', async () => {
  const css = await read('assets/site.css');
  assert.match(css, /--violet-500:\s*#8d53d6\b/i);
  assert.match(css, /--violet-400:\s*#a876dc\b/i);
  assert.match(css, /--violet-700:\s*#6934b5\b/i);
  assert.match(css, /--brand:\s*var\(--accent\)/);
  assert.match(css, /\.brand-sword\s*\{[^}]*linear-gradient\(135deg,\s*var\(--wordmark-start\),\s*var\(--wordmark-end\)\)[^}]*background-clip:\s*text/);
  assert.doesNotMatch(css, /#(?:a855f7|c084fc|9333ea|b26ee9|9245dc)\b/i);
  assert.match(css, /@media\s*\(forced-colors:\s*active\)/);
});

test('navigation exposes separate sign-in and sign-up entries, with Contact only in the footer', async () => {
  for (const page of ['index.html','products/orna/index.html','products/orna/download/index.html']) {
    const html=await read(page);
    const header=html.slice(0,html.indexOf('</header>'));
    assert.match(header,/href="\/account\/">Sign in<\/a>/);
    assert.match(header,/href="\/account\/\?mode=signup">Sign up<\/a>/);
    assert.match(header,/class="nav-console" href="\/console\/" hidden>Console<\/a>/);
    assert.match(header,/class="nav-profile" href="\/account\/\?view=profile" hidden/);
    assert.match(header,/data-account-nav/);
    assert.doesNotMatch(header,/Contact|>Account</);
    if(page!=='products/orna/download/index.html')assert.match(html.slice(html.indexOf('<footer')),/>Contact<\/a>/);
  }
});

test('verification resend is part of the dedicated post-registration panel', async () => {
  const html=await read('account/index.html');
  assert.match(html,/<div id="verification-panel" hidden>[\s\S]*?id="resend" class="primary"/);
  assert.doesNotMatch(html.match(/<div id="account-links"[\s\S]*?<\/div>/)[0],/id="resend"/);
});


test('macOS installer is available only on the dedicated download page', async () => {
  for (const page of ['index.html','products/orna/index.html']) {
    const html=await read(page);
    assert.doesNotMatch(html,/id="orna-direct-download"|href="\/api\/products\/orna\/download\/macos"|Installation instructions/);
    assert.match(html,/Store links will be added when available/);
    assert.match(html,/Contact us about Orna/);
  }
  const download=await read('products/orna/download/index.html');
  assert.match(download,/id="orna-direct-download" hidden/);
  assert.match(download,/href="\/api\/products\/orna\/download\/macos">Download for macOS/);
  assert.doesNotMatch(download,/Open the installer and follow the on-screen instructions/);
  const js=await read('assets/site.js');
  assert.match(js,/method: 'HEAD'/);
  assert.match(js,/response\.headers\.get\('content-type'\) !== config\.type/);
  assert.match(js,/type: 'application\/x-apple-diskimage'/);
  assert.match(js,/type: 'application\/octet-stream'/);
});

test('download navigation is product-scoped and the download page offers a live release and installation guidance', async () => {
  const header = html => html.slice(0, html.indexOf('</header>'));
  const home = await read('index.html');
  assert.doesNotMatch(header(home), /nav-download|>Download</);
  for (const page of ['index.html','products/orna/index.html']) {
    assert.match(await read(page), /class="secondary" href="\/products\/orna\/download\/">Install Orna/);
  }
  for (const page of ['products/orna/index.html','products/orna/download/index.html']) {
    assert.match(header(await read(page)), /class="nav-download" href="\/products\/orna\/download\/"/);
  }
  const download = await read('products/orna/download/index.html');
  assert.match(header(download), /aria-current="page"/);
  assert.match(download, /id="orna-direct-download" hidden/);
  assert.match(download, /<a class="primary" href="\/api\/products\/orna\/download\/macos">Download for macOS[\s\S]*?<span id="orna-download-version"[^>]*hidden><\/span>[\s\S]*?<\/a>/);
  assert.doesNotMatch(download, /<p id="orna-download-version"/);
  assert.match(download, /id="orna-download-status"[^>]*role="status"/);
  assert.match(download, /macOS 12\+ · Apple silicon &amp; Intel/);
  for (const browser of ['edge','chrome']) {
    assert.match(download, new RegExp('src="/assets/browser-'+browser+'\\.svg"'));
    const logo = await read('assets/browser-'+browser+'.svg');
    assert.match(logo, /<svg\b/);
    assert.doesNotMatch(logo, /<script\b|<foreignObject\b|https?:[^"']+\.(?:png|jpg|svg)/i);
  }
  assert.match(download, /href="\/api\/products\/orna\/download\/macos"/);
  assert.match(download, /href="\/api\/products\/orna\/download\/windows"/);
  assert.match(download, /Windows 10\/11 · x64/);
  assert.doesNotMatch(download, /follow the on-screen instructions|download-hint/);
  assert.match(download, /check for updates in Orna’s About page/);
  assert.match(download, /href="\/products\/orna\/documentation\/#installation"[^>]*>Installation help/);
  assert.match(download, /id="macos-install"[^>]*hidden/); assert.match(download, /Developer mode/); assert.match(download, /Load unpacked/);
  const doc = await read('products/orna/documentation/index.html');
  assert.match(doc, /id="installation"/);
  assert.match(doc, /Developer mode/);
  assert.match(doc, /Load unpacked/);
  assert.match(doc, /not notarized/);
  assert.match(doc, /Do not uninstall/);
  assert.match(doc, /Check for updates/);
});

test('admin page is routed through the Worker and excluded from indexing', async () => {
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  assert.ok(config.assets.run_worker_first.includes('/admin'));
  assert.ok(config.assets.run_worker_first.includes('/admin/*'));
  const html=await read('admin/orna/index.html');
  assert.match(html,/name="robots" content="noindex, nofollow"/);
  assert.match(html,/id="admin-list" hidden/);
  assert.match(html,/id="admin-detail" hidden/);
});

test('download page uses the extension version endpoint, never the native DMG filename',async()=>{
  const js=await read('assets/site.js');
  assert.match(js,/\/api\/products\/orna\/download\/version/);
  assert.doesNotMatch(js,/Orna-Installer-|content-disposition/);
});

test('admin distinguishes synced reading records from PDF progress entries',async()=>{
  const html=await read('admin/orna/index.html'), js=await read('assets/admin.js');
  assert.match(html,/>Cloud records<\/th>/);
  assert.match(html,/saved webpages and PDFs/);
  assert.match(js,/\['Web records',count\(user.web_record_count\)\]/);
  assert.match(js,/\['Online PDF records',count\(user.online_pdf_record_count\)\]/);
  assert.match(js,/\['Local PDF records',count\(user.local_pdf_record_count\)\]/);
  assert.match(js,/\['PDF progress entries',count\(user.progress_record_count\)\]/);
});

test('admin shows cached PDF storage totals on list and detail without a query-time storage scan',async()=>{
  const html=await read('admin/orna/index.html'),js=await read('assets/admin.js');
  assert.match(html,/>Cloud storage<\/th>/);
  assert.match(js,/cell\(row,storage\(user\)\)/);
  assert.match(js,/\['Cloud storage',storage\(user\)\]/);
  assert.match(js,/colSpan=7/);
  const server=await readFile(new URL('../src/shared/admin/admin.mjs',import.meta.url),'utf8');
  assert.match(server,/u\.orna_storage_bytes AS cloud_storage_bytes/);
  assert.doesNotMatch(server,/orna_pdf_storage|orna_pdf_objects|orna_storage_usage/);
});

test('profile has compact independent editing controls rather than a product list or global save form',async()=>{
  const html=await read('account/index.html');
  const profile=html.slice(html.indexOf('id="profile-settings"'),html.indexOf('id="signout"'));
  assert.match(profile,/id="profile-name-display"/);
  assert.match(profile,/id="profile-name-form"[^>]*hidden/);
  assert.match(profile,/aria-label="Edit username"/);
  assert.match(profile,/id="profile-email"/);
  assert.match(profile,/id="profile-file"[^>]*type="file"/);
  assert.match(profile,/id="profile-password-form" hidden/);
  assert.doesNotMatch(profile,/Save changes|id="account-products"/);
});
