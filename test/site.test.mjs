import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access, readdir } from 'node:fs/promises';
const read = path => readFile(new URL('../public/'+path, import.meta.url), 'utf8');
test('home and permanent product route share the current landing design', async () => {
  const home = await read('index.html');
  const product = await read('products/orna/index.html');
  assert.equal(product.replace('class="menu-toggle" aria-current="page"','class="menu-toggle"').replace(/^.*class="nav-(?:download|docs|pricing)".*\n/gm, ''), home.replace('class="primary" href="/products/orna/">Explore Orna', 'class="primary" href="#features">Explore Orna').replace('https://swordlab.dev/"', 'https://swordlab.dev/products/orna/"').replace('SwordLab - Software, designed with humanity', 'Orna - SwordLab').replace('SwordLab creates software designed with humanity. Discover our products, starting with Orna.', 'Orna by SwordLab. Collect webpages and PDFs, organize your reading, and return to the ideas that matter.'));
  assert.match(home, /<title>SwordLab - Software, designed with humanity<\/title>/);
  assert.match(product, /<title>Orna - SwordLab<\/title>/);
  await assert.rejects(access(new URL('../public/products/weblibrary/', import.meta.url)), {code:'ENOENT'});
  assert.match(home, /aria-controls="product-list"/);
  assert.match(home, /href="\/products\/orna\/"/);
  assert.doesNotMatch(home, /id="availability"/);
  assert.doesNotMatch(product, /id="availability"/);
  assert.doesNotMatch(home, /Store links will be added when available/);
  assert.doesNotMatch(product, /Store links will be added when available/);
  assert.doesNotMatch(home, /WebLibrary|WebReader/);
  assert.match(home, /<h1 id="hero-title" data-i18n-compact>A simple yet powerful <em>browser-native reader\.<\/em><\/h1>/);
  assert.doesNotMatch(home, /class="lede"/);
  assert.doesNotMatch(product, /class="lede"/);
  assert.doesNotMatch(home, /class="roadmap-note"/);
  assert.doesNotMatch(product, /class="roadmap-note"/);
  assert.doesNotMatch(product, /WebLibrary|WebReader/);
});
test('public pages use the official SwordLab contact address, never a personal mailbox', async () => {
  const pages = ['index.html', 'products/orna/index.html', 'products/orna/download/index.html',
    'products/orna/documentation/index.html', 'products/orna/pricing/index.html',
    'privacy/index.html', 'privacy/en/index.html', 'terms/index.html', 'refund-policy/index.html'];
  for (const page of pages) {
    const html = await read(page);
    assert.match(html, /href="mailto:contact@swordlab\.dev">Contact<\/a>/, page);
  }
  for (const path of await readdir(new URL('../public/', import.meta.url), {recursive: true})) {
    if (!/\.(?:html|js|mjs|json|txt|xml)$/i.test(path)) continue;
    assert.doesNotMatch(await read(path), new RegExp('dj' + '@swordlab\\.dev', 'i'), path);
  }
  for (const page of ['privacy/index.html', 'privacy/en/index.html', 'terms/index.html', 'refund-policy/index.html']) {
    assert.match(await read(page), /href="mailto:contact@swordlab\.dev">contact@swordlab\.dev<\/a>/, page);
  }
  assert.match(await read('products/orna/documentation/index.html'), /href="mailto:contact@swordlab\.dev">Contact SwordLab<\/a>/);
});
test('internal links resolve and anchors exist', async () => {
  for (const page of ['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html','privacy/index.html','privacy/en/index.html','products/orna/pricing/index.html','console/orna/subscription/index.html','console/orna/devices/index.html','terms/index.html','refund-policy/index.html']) {
    const html = await read(page);
    for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (['/api/products/orna/install/crx/windows/remove.cmd','/api/products/orna/install/crx/chrome/windows/remove.cmd'].includes(link)) continue; // Worker attachment route, covered by API tests.
      if (link.startsWith('/')) {
        const file = link.endsWith('/') ? link+'index.html' : link;
        await access(new URL('../public'+file, import.meta.url));
      } else if (link.startsWith('#')) {
        assert.ok(html.includes('id="'+link.slice(1)+'"'), link);
      }
    }
  }
});
test('published privacy content uses English as its canonical source and preserves privacy boundaries', async () => {
  const policy = await read('privacy/index.html');
  assert.match(policy, /Orna does not upload progress by default/);
  assert.doesNotMatch(policy, /data-i18n-ignore|<hr>|lang="zh-CN"|Orna 默认不上传阅读进度/);
  assert.equal([...policy.matchAll(/<h1(?:\s|>)/g)].length,1);
  assert.match(policy, /mailto:contact@swordlab.dev/);
  assert.match(policy, /An optional SwordLab account/);
  assert.match(policy, /English original shall prevail/);
  assert.match(policy, /href="\/privacy\/en\/">View the English original<\/a>/);
  assert.match(policy, /optional resized profile photo/);
  assert.match(policy, /Local PDF source paths and total page counts are private catalog metadata/);
  assert.match(policy, /PDF thumbnails and archived PDFs in Orna Cloud/);
  assert.match(policy, /For account deletion/);
});

test('both landing and policy pages load the shared theme initializer', async () => {
  for (const page of ['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html','privacy/index.html','privacy/en/index.html','products/orna/pricing/index.html','terms/index.html','refund-policy/index.html']) {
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
      assert.match(section, /<b>Dropbox<\/b>/);
      assert.doesNotMatch(section, /evernote/i);
      assert.match(section, /PDF storage in Google Drive and Dropbox is planned/);
      assert.match(section, /planned/i);
      assert.doesNotMatch(section, /Orna Cloud available|class="benefit-status"/);
      assert.match(section, /Orna Cloud/);
      assert.match(section, /Cloud sync is your choice/);
      assert.match(section, /local storage by default|stay in your browser by default/i);
      assert.doesNotMatch(section, /never stored on SwordLab servers/);
    }
    if (id === 'cross-device') {
      assert.doesNotMatch(section, /class="roadmap-note"/);
      assert.match(section, /Across devices\. <em>Keep your place\.<\/em>/);
      assert.doesNotMatch(section, /New device/);
    }
  }
});

test('landing slogans remain concise without explicit line breaks', async () => {
  const html = await read('index.html');
  const headings = [...html.matchAll(/<h[123]\b[^>]*>(.*?)<\/h[123]>/gs)];
  assert.equal(headings.length, 14);
  for (const [, heading] of headings) {
    assert.doesNotMatch(heading, /<br\b|[\u3400-\u9fff]/i);
    assert.ok(heading.replace(/<[^>]+>/g, '').length <= (heading.includes('browser-native reader') ? 44 : 42), heading);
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


test('installation heading has no redundant tagline', async () => {
  const html=await read('products/orna/download/index.html');
  assert.doesNotMatch(html,/Native to your browser\. Always up to date\./);
});

test('installation has a single browser-native wizard and no legacy installer entry', async () => {
  for (const page of ['index.html','products/orna/index.html','products/orna/download/index.html']) {
    const html=await read(page);
    assert.doesNotMatch(html,/id="orna-direct-download"|href="\/api\/products\/orna\/download\/(?:macos|windows)|class="download-card"/);
  }
  const download=await read('products/orna/download/index.html');
  assert.match(download,/id="crx-install"/);
  assert.doesNotMatch(download,/Load unpacked|Enable Developer mode|Choose installation folder|orna-install\.js/);
  for(const state of ['download','approve','policy','install','verify','done','error','mismatch','unavailable','unsupported'])assert.match(download,new RegExp('data-crx-step="'+state+'"'));
  assert.match(download,/id="crx-download-profile" class="primary crx-primary"/);
  assert.match(download,/class="secondary" data-crx-go="policy" type="button">Next/);
  assert.match(download,/id="crx-install-link" class="primary crx-primary" referrerpolicy="no-referrer-when-downgrade"><span data-i18n-source="Install Orna">Install Orna<\/span> <span id="crx-release-version"/);
  assert.doesNotMatch(await read('assets/site.js'),/downloadPlatforms/);
});

test('extension installation omits redundant instructions', async () => {
  const html=await read('products/orna/download/index.html');
  const install=html.slice(html.indexOf('data-crx-step="install"'),html.indexOf('data-crx-step="verify"'));
  assert.doesNotMatch(install,/Click Install and confirm the installation|Browser-native extension/);
  assert.match(install,/Orna for <span data-browser-name>Microsoft Edge<\/span>/);
  assert.match(install,/id="crx-install-link"/);
});

test('installation failure has one retry action and a consistent Back button', async () => {
  const html=await read('products/orna/download/index.html');
  const error=html.slice(html.indexOf('data-crx-step="error"'),html.indexOf('data-crx-step="mismatch"'));
  assert.match(error,/<button class="primary crx-primary" data-crx-go="policy" type="button">Try again/);
  assert.match(error,/<div class="crx-secondary"><button data-crx-go="authorization" type="button">← Back<\/button><\/div>/);
  assert.equal([...error.matchAll(/<button\b/g)].length,2);
  assert.doesNotMatch(error,/Check authorization|Check again|crx-retry/);
  assert.match(error,/Make sure the Orna profile is installed, then quit and reopen Edge\./);
  assert.match(error,/Make sure the authorization file completed successfully and reload policies in Edge\./);
  assert.doesNotMatch(error,/orna-refresh-policy|Download refresh command/i);
  assert.doesNotMatch(await read('assets/orna-crx-install.js'),/crx-retry/);
});

test('profile approval offers a direct System Settings link and a manual fallback', async () => {
  const html=await read('products/orna/download/index.html');
  const approval=html.slice(html.indexOf('data-crx-step="approve"'),html.indexOf('data-crx-step="policy"'));
  assert.match(approval,/href="x-apple\.systempreferences:com\.apple\.Profiles-Settings\.extension"/);
  assert.match(approval,/Open System Settings/);
  assert.match(approval,/System Settings → General → <strong>Device Management<\/strong>/);
  assert.match(approval,/<\/ol>[\s\S]*?<div class="crx-approval-actions">\s*<a class="primary" href="x-apple\.systempreferences:[^"]+"[\s\S]*?<\/a>\s*<button class="secondary" data-crx-go="policy"/);
  assert.equal([...approval.matchAll(/<li>/g)].length,6); // Three instructions per platform.
  assert.match(approval,/class="crx-macos-only"[\s\S]*?crx-profile-instructions/);
  assert.match(approval,/class="crx-windows-only"[\s\S]*?Open Orna-authorize\.cmd/);
  assert.doesNotMatch(approval,/Restart Microsoft Edge/);
  assert.doesNotMatch(approval.slice(approval.indexOf('<ol'),approval.indexOf('</ol>')),/<(?:a|button)\b/);
  assert.doesNotMatch(approval,/Complete the authorization|Once you have installed|Download again|crx-download-again/);
  assert.match(approval,/<button type="button" data-crx-go="download">← Back<\/button>/);
  assert.doesNotMatch(await read('assets/orna-crx-install.js'),/crx-download-again|crx-approve-error/);
  assert.match(approval,/older macOS versions, search for Profiles/);
  const doc=await read('products/orna/documentation/index.html');
  assert.match(doc,/System Settings → General → Device Management/);
  const installDoc=doc.slice(doc.indexOf('id="installation"'),doc.indexOf('<h3>Update Orna</h3>'));
  assert.match(installDoc,/Command \+ Q \(⌘Q\)/);
  assert.match(installDoc,/Continue after restart/);
  assert.doesNotMatch(installDoc,/orna-refresh-policy|Download refresh command/i);
});

test('download navigation is product-scoped and the new installation page has browser guidance', async () => {
  const header=html=>html.slice(0,html.indexOf('</header>'));
  assert.doesNotMatch(header(await read('index.html')), /nav-download|>Download</);
  for(const page of ['index.html','products/orna/index.html'])assert.match(await read(page),/class="secondary" href="\/products\/orna\/download\/">Install Orna/);
  for(const page of ['products/orna/index.html','products/orna/download/index.html'])assert.match(header(await read(page)),/class="nav-download" href="\/products\/orna\/download\/"/);
  const download=await read('products/orna/download/index.html');
  for(const page of ['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html']){
    const html=await read(page);
    assert.match(html,/Google Chrome/i,page);
    assert.match(html,/Microsoft Edge/i,page);
  }
  assert.match(header(download),/aria-current="page"/);
  for(const browser of ['edge','chrome']){
    assert.ok(download.includes('src="/assets/browser-'+browser+'.svg"'));
    const logo=await read('assets/browser-'+browser+'.svg');
    assert.match(logo,/<svg\b/);
    assert.doesNotMatch(logo,/<script\b|<foreignObject\b|https?:[^"']+\.(?:png|jpg|svg)/i);
  }
  assert.doesNotMatch(download,/Automatic updates|No developer mode|No companion app|Installation help|crx-benefits|crx-help/);
  assert.doesNotMatch(await read('assets/orna-crx-install.js'),/crx-benefits/);
  const doc=await read('products/orna/documentation/index.html');
  assert.match(doc,/id="installation"/);
  assert.match(doc,/Download Profile/);
  assert.match(doc,/Windows authorization file/);
  assert.match(doc,/not Apple-signed/);
  assert.match(doc,/Do not uninstall/);
  assert.doesNotMatch(doc,/Load unpacked|Developer mode/);
});

test('admin page is routed through the Worker and excluded from indexing', async () => {
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  assert.equal(config.assets.run_worker_first,true);
  const html=await read('admin/orna/index.html');
  assert.match(html,/name="robots" content="noindex, nofollow"/);
  assert.match(html,/id="admin-list" hidden/);
  assert.match(html,/id="admin-detail" hidden/);
});

test('download page uses the CRX release version, never the native installer filename',async()=>{
  const js=await read('assets/orna-crx-install.js');
  assert.ok(js.includes('/api/products/orna/install/crx'));
  assert.ok(js.includes("'v'+release.version"));
  assert.doesNotMatch(js,/Orna-Installer-|download\/version/);
});

test('admin distinguishes synced reading records from PDF 进度记录',async()=>{
  const html=await read('admin/orna/index.html'), js=await read('assets/admin.js');
  assert.match(html,/>云端记录<\/th>/);
  assert.match(html,/已同步的网页与 PDF/);
  assert.match(js,/\['网页记录',count\(user.web_record_count\)\]/);
  assert.match(js,/\['在线 PDF 记录',count\(user.online_pdf_record_count\)\]/);
  assert.match(js,/\['本地 PDF 记录',count\(user.local_pdf_record_count\)\]/);
  assert.match(js,/\['PDF 进度记录',count\(user.progress_record_count\)\]/);
});

test('admin shows cached PDF storage totals on list and detail without a query-time storage scan',async()=>{
  const html=await read('admin/orna/index.html'),js=await read('assets/admin.js');
  assert.match(html,/>云端存储<\/th>/);
  assert.match(js,/cell\(row,storage\(user\)\)/);
  assert.match(js,/\['云端存储',storage\(user\)\]/);
  assert.match(js,/colSpan=8/);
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


test('successful installation Get started opens Orna itself',async()=>{
 const html=await read('products/orna/download/index.html');
 const done=html.slice(html.indexOf('data-crx-step="done"'),html.indexOf('data-crx-step="error"'));
 assert.match(done,/<button id="crx-get-started" class="primary crx-primary" type="button"><span id="crx-get-started-label">Get started/);
 assert.doesNotMatch(done,/href="[^"]*documentation/);
 assert.match(done,/id="crx-open-error"[^>]*hidden/);
});


test('installed version mismatch uses an Orna update handoff, not page reload',async()=>{
 const html=await read('products/orna/download/index.html');
 const mismatch=html.slice(html.indexOf('data-crx-step="mismatch"'),html.indexOf('data-crx-step="unavailable"'));
 assert.match(mismatch,/id="crx-open-update"/);
 assert.match(mismatch,/Open Orna to update/);
 assert.match(mismatch,/id="crx-update-open-error"[^>]*hidden/);
 assert.match(mismatch,/id="crx-update-legacy"[^>]*hidden/);
 assert.doesNotMatch(mismatch,/Check again|crx-check-update/);
});

test('product navigation retains the Install label when generated from the landing page', async () => {
  const product=await read('products/orna/index.html');
  const generator=await readFile(new URL('../scripts/build.mjs',import.meta.url),'utf8');
  for(const [name,source] of [['product page',product],['build script',generator]]) {
    assert.match(source,/class="nav-download"[^>]*>[\s\S]*?<\/svg>Install<\/a>/,name);
  }
});

test('the stable English privacy URL has the exact canonical policy and no automatic localization',async()=>{
  const localized=await read('privacy/index.html'), english=await read('privacy/en/index.html');
  const policy=html=>html.match(/<section id="privacy-policy">([\s\S]*?)<\/section>/)[1];
  assert.equal(policy(english),policy(localized));
  assert.match(english,/<html lang="en">/);
  assert.doesNotMatch(english,/site-i18n(?:-catalog|-page)?\.js/);
  assert.match(english,/This is the authoritative English version of the Privacy Policy\./);
  assert.match(english,/href="\/privacy\/">View in your preferred language<\/a>/);
});

test('Orna Cloud brand is one canonical SVG across landing, console and admin',async()=>{
  const svg=await read('assets/orna-cloud.svg');
  assert.match(svg,/stroke="#8050C4"/);
  assert.match(svg,/M17\.5 19H9a7 7 0 1 1 6\.71-9h1\.79a4\.5 4\.5 0 1 1 0 9Z/);
  for(const page of ['index.html','products/orna/index.html']){
    const html=await read(page);
    assert.match(html,/<img src="\/assets\/orna-cloud\.svg"[^>]*><b>Orna Cloud<\/b>/);
  }
  const settings=await read('console/orna/index.html');
  assert.match(settings,/value="orna_cloud"><img src="\/assets\/orna-cloud\.svg"/);
  assert.match(settings,/class="settings-nav-item"[^>]*><img src="\/assets\/orna-cloud\.svg"/);
  assert.match(await read('admin/orna/index.html'),/<h3[^>]*><img src="\/assets\/orna-cloud\.svg"[^>]*>Orna Cloud<\/h3>/);
});

test('public navigation marks only the current destination', async () => {
  for(const [path,active] of [['index.html',null],['products/orna/index.html','menu-toggle'],['products/orna/documentation/index.html','nav-docs'],['products/orna/pricing/index.html','nav-pricing'],['products/orna/download/index.html','nav-download']]){
    const header=(await read(path)).split('</header>')[0];
    const marked=[...header.matchAll(/<(?:a|button)\b[^>]*aria-current="page"[^>]*>/g)].map(m=>m[0].match(/class="([^"]+)"/)?.[1]);
    assert.deepEqual(marked,active?[active]:[],path);
  }
});
test('pricing keeps only its headline and plans', async () => {
  const html=await read('products/orna/pricing/index.html');
  assert.doesNotMatch(html,/billing-privacy|billing-preview-note|Start free\. Take your reading library further/);
  assert.match(html,/Your reading\. <em>Your choice\.<\/em>/);
  assert.equal((html.match(/class="billing-plan\b/g)||[]).length,3);
});

test('landing preview presents only the reading library, without a decorative outer frame', async () => {
  for (const page of ['index.html', 'products/orna/index.html']) {
    const html = await read(page);
    assert.match(html, /class="hero-art" role="img" aria-label="[^"]+">\s*<div class="library-window preview-library" aria-hidden="true">/);
    assert.doesNotMatch(html, /class="(?:panel-glow|art-label|art-index|art-footer)"/);
  }
  const css = await read('assets/site.css');
  for (const [, rule] of css.matchAll(/\.hero-art\s*\{([^}]+)\}/g)) {
    assert.doesNotMatch(rule, /(?:min-height|padding(?:-inline)?|border(?:-radius)?|background|box-shadow|overflow)\s*:/);
  }
});
