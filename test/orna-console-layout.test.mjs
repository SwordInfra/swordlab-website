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
  const device=await read('src/products/orna/device-ui.mjs');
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
