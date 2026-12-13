import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../src/index.mjs';
const path='/console/orna/devices/';
const assets={fetch:async()=>new Response(await readFile(new URL('../public'+path+'index.html',import.meta.url),'utf8'),{headers:{'content-type':'text/html','etag':'old'}})};
test('device console is enabled independently from checkout and uses brand primary buttons',async()=>{
 const get=()=>worker.fetch(new Request('https://swordlab.dev'+path),{ASSETS:assets,AUTH_DB:{},BETTER_AUTH_SECRET:'s'.repeat(48),ORNA_COMMERCIALIZATION_ENABLED:'false'},{});
 const on=await get();
 assert.equal(on.status,200);
 assert.equal(on.headers.get('cache-control'),'no-store');
 assert.equal(on.headers.get('etag'),null);
 const html=await on.text();
 assert.match(html,/orna-devices\.js/);
 assert.match(html,/device-confirm-remove/);
 assert.doesNotMatch(html,/Coming soon/);
 const js=await readFile(new URL('../public/assets/orna-devices.js',import.meta.url),'utf8');
 assert.match(js,/primary device-remove/);
 assert.match(js,/device\.ip/);
 assert.doesNotMatch(js,/\.innerHTML\s*=/);
});

test('device overview and removal dialog have distinct visual roles and no duplicated warning',async()=>{
 const on=await worker.fetch(new Request('https://swordlab.dev'+path),{ASSETS:assets,AUTH_DB:{},BETTER_AUTH_SECRET:'s'.repeat(48)}, {});
 const html=await on.text();
 assert.match(html,/<h2 id="device-usage-title">Device usage<\/h2>/);
 assert.match(html,/id="device-plan" class="device-plan cloud-plan-badge"/);
 assert.match(html,/id="device-dialog-summary"/);
 assert.equal((html.match(/Removing a device signs it out without deleting its local reading data\./g)||[]).length,1);
 const css=await readFile(new URL('../public/assets/orna-billing.css',import.meta.url),'utf8');
 assert.match(css,/\.device-remove\{[^}]*color:#fff[^}]*background:var\(--button\)/);
 assert.match(css,/\.device-remove:hover\{[^}]*background:var\(--button-hover\)/);
 assert.match(css,/\.device-confirm-remove\{[^}]*background:/);
 const js=await readFile(new URL('../public/assets/orna-devices.js',import.meta.url),'utf8');
 assert.match(js,/Intl\.RelativeTimeFormat/);
 assert.match(js,/device-active/);
});
