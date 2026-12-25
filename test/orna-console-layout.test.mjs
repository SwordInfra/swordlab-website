import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {liveBillingPage} from '../src/products/orna/live-billing-ui.mjs';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
test('console usage is in its owning page, not subscription; trial has no activation CTA',async()=>{
  const html=liveBillingPage('/console/orna/subscription/',await read('public/console/orna/subscription/index.html'),{checkout:true});
  assert.doesNotMatch(html,/id="billing-usage"|id="billing-trial"/);
  assert.match(html,/id="billing-pending"[^>]*class="settings-card/);
  const sync=await read('public/console/orna/index.html');
  assert.ok(sync.indexOf('id="cloud-usage"')>0&&sync.indexOf('id="cloud-usage"')<sync.indexOf('id="sync-form"'));
  assert.match(sync,/id="local-pdf-entitlement"/);
  assert.match(sync,/id="online-pdf-entitlement"/);
  assert.match(sync,/id="cloud-entitlement"/);
  const device=await read('public/console/orna/devices/index.html');
  assert.match(device,/class="settings-card[^"]*"[^>]*aria-labelledby="device-list-title"/);
  const js=await read('public/assets/orna-live-billing.js');
  assert.doesNotMatch(js,/api\('usage'\)|api\('trial',/);
});

test('cloud sync has three directly labelled sections and paid-only gold membership marks',async()=>{
  const html=await read('public/console/orna/index.html');
  assert.doesNotMatch(html,/settings-description|sync-settings-divider|Keep your library and reading progress in sync across devices\./);
  assert.match(html,/<p id="cloud-usage-description" class="settings-hint">View synced records, cloud storage usage, and plan limits\.<\/p>/);
  assert.match(html,/<p class="settings-hint">Choose how your library and reading progress are synced\.<\/p>/);
  assert.match(html,/<h2 id="pdf-storage-title">PDF settings<\/h2>/);
  assert.match(html,/<p class="settings-hint">Manage how PDF files are synced and stored\.<\/p>/);
  assert.match(html,/id="cloud-plan" class="device-plan cloud-plan-badge"/);
  const css=await read('public/assets/account.css');
  assert.match(css,/\.sync-panel \.sync-option\{[^}]*border:0/);
  const billing=await read('public/assets/orna-billing.css');
  assert.match(billing,/\.cloud-plan-badge:is\(\[data-plan=plus\],\[data-plan=pro\]\)::before\{[^}]*mask:/);
  assert.doesNotMatch(billing,/\.sync-settings-divider/);
});

test('PDF URL is a nested themed select and entitlement visibility remains dynamic',async()=>{
  const html=await read('public/console/orna/index.html');
  for(const id of ['cloud-entitlement','local-pdf-entitlement','online-pdf-entitlement']){
    assert.match(html,new RegExp('<small[^>]*>[^<]+</small><span id="'+id+'" class="entitlement-hint" hidden><svg[^>]*aria-hidden="true"[^>]*>[\\s\\S]*?</svg><span>[^<]+</span></span></span>'));
  }
  assert.match(html,/<div class="online-pdf-group" role="group" aria-labelledby="online-pdf-label">[\s\S]*?id="online-pdf-label"[\s\S]*?id="online-pdf-preference"[\s\S]*?class="pdf-subsetting-marker"[\s\S]*?name="online_pdf_preference"[\s\S]*?<\/div>/);
  const css=await read('public/assets/account.css');
  const shared=await read('public/assets/site.css');
  assert.match(shared,/select::picker\(select\)/);
  assert.match(shared,/appearance:base-select/);
  assert.match(shared,/option::checkmark/);
  assert.match(css,/\.sync-panel \.entitlement-hint\{[^}]*color:var\(--accent\)/);
});

test('all Orna console settings use one page heading without redundant breadcrumbs or generic subtitles',async()=>{
  for(const path of ['console/orna','console/orna/reading','console/orna/devices','console/orna/authorizations','console/orna/data','console/orna/subscription']){
    const html=await read('public/'+path+'/index.html');
    assert.equal((html.match(/<h1\b/g)||[]).length,1,path);
    assert.doesNotMatch(html,/class="settings-breadcrumb"|class="settings-description"/,path);
  }
});

test('Reader uses its own navigation label, not the reading-status translation',async()=>{
  for(const path of ['console/orna','console/orna/reading','console/orna/devices','console/orna/authorizations','console/orna/data','console/orna/subscription']){
    const html=await read('public/'+path+'/index.html');
    assert.match(html,/href="\/console\/orna\/reading\/"(?: aria-current="page")?><img[^>]+>Reader<\/a>/);
  }
  const page=await read('public/console/orna/reading/index.html');
  assert.match(page,/<h1 id="reading-title">Reader<\/h1>/);
  assert.match(page,/popovertarget="ai-model-hint"/);
  assert.match(page,/id="ai-model-hint"[^>]*popover="auto"/);
  const catalog=await read('public/assets/site-i18n-catalog.js');
  for(const name of ['阅读器','閱讀器','リーダー'])assert.ok(catalog.includes('"Reader": "'+name+'"'));
  for(const name of ['阅读中','閱讀中','読書中'])assert.ok(catalog.includes('"Reading": "'+name+'"'));
});

test('Reader settings keep the AI model and omit browser-specific preferences',async()=>{
  const html=await read('public/console/orna/reading/index.html');
  assert.doesNotMatch(html,/reader-entitlement|reader-enabled|reader-message|reader-retry|id="reader-(?:hint|info|label)"|orna-reader-settings|Microsoft Edge|Chrome|Plus \/ Pro exclusive/);
  assert.match(html,/id="ai-model-info"[^>]*><svg width="20" height="20"[^>]*stroke-width="2"/);
  const css=await read('public/assets/account.css');
  assert.match(css,/\.reader-info\{[^}]*width:28px[^}]*height:28px[^}]*color:var\(--accent\)/);
  const js=await read('public/assets/orna-translation-settings.js');
  assert.doesNotMatch(js,/reader_entitled_until|reader_enabled|\/api\/products\/orna\/settings/);
});
