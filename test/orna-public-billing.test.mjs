import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../src/index.mjs';

const read=path=>readFile(new URL('../public/'+path,import.meta.url),'utf8');
const origin='https://swordlab.dev';
test('prelaunch commercial UI is public but all commercial APIs remain gated',async()=>{
  const paths=['/products/orna/pricing','/products/orna/pricing/','/products/orna/pricing/index.html','/console/orna/subscription/','/console/orna/devices/'];
  const env={ORNA_COMMERCIALIZATION_ENABLED:'false',ASSETS:{fetch:async()=>new Response('public UI')},AUTH_DB:{prepare(){assert.fail('prelaunch must not access DB');}}};
  for(const path of paths){
    const res=await worker.fetch(new Request(origin+path),env,{});
    assert.equal(res.status,200,path);
    assert.equal(await res.text(),'public UI');
    assert.equal((await worker.fetch(new Request(origin+path,{method:'POST'}),env,{})).status,404,path);
  }
  for(const path of ['/api/products/orna/billing/v1/checkout','/api/products/orna/billing/v1/trial','/api/products/orna/billing/v1/entitlements','/api/orna/v1/billing/trial','/api/orna/v1/billing/entitlements','/api/products/orna/billing/v1/webhook','/products/orna/pricing/activate','/console/orna/devices/revoke']){
    for(const method of ['GET','POST'])assert.equal((await worker.fetch(new Request(origin+path,{method}),env,{})).status,404,path);
  }
});
test('public pricing, install and console explicitly announce coming soon without pretending billing is enabled',async()=>{
  const html=await read('products/orna/pricing/index.html');
  for(const value of ['Free','$0','Plus','$5','Pro','$10','20 GB','100 GB','1,000','1 online device','3 online devices','10 online devices','Local PDF cloud storage'])assert.ok(html.includes(value),value);
  assert.match(html,/Library and PDF progress sync/);
  assert.doesNotMatch(html,/Local PDF progress sync|Library and online PDF progress sync/);
  assert.equal((html.match(/<button[^>]*disabled[^>]*>Coming soon<\/button>/g)||[]).length,2);
  assert.match(html,/href="\/products\/orna\/download\/">Get started/);
  assert.doesNotMatch(html,/noindex|Private preview|Design preview|paddle\.js|\/api\/.*billing/);
  assert.doesNotMatch(html,/billing-privacy|billing-preview-note|Start free\. Take your reading library further/);
  for(const path of ['products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html'])assert.match(await read(path),/href="\/products\/orna\/pricing\/"/);
  assert.doesNotMatch(await read('index.html'),/\/orna\/pricing\//);
  const install=await read('products/orna/download/index.html');
  assert.match(install,/id="crx-install"/);
  assert.match(install,/7-day Pro trial is coming soon/);
  assert.match(install,/Free to install\. No account required\./);
  const console=await read('console/orna/subscription/index.html');
  assert.match(console,/Coming soon/);
  assert.match(console,/Existing Cloud Sync access is unchanged/);
  assert.doesNotMatch(console,/Illustrative usage|Orna Plus \(example\)|6\.4 \/ 20 GB|328 \/ 1,000|\/api\/.*billing/);
  assert.match(await read('console/orna/devices/index.html'),/Coming soon/);
  assert.match(await read('console/orna/index.html'),/href="\/console\/orna\/subscription\/"/);
});

test('Paddle review documents are real public pages linked from pricing and product navigation',async()=>{
  for(const path of ['terms/','privacy/','refund-policy/']){
    const html=await read(path+'index.html');
    assert.doesNotMatch(html,/noindex|Private preview|Illustrative usage/);
    assert.match(html,/SwordLab/);
    assert.doesNotMatch(html,/coming soon|planned (?:monthly subscriptions|refund|seven-day)|when subscriptions launch|after launch|not currently available|no purchases can be made|commercialization is disabled/i);
    assert.match(html,/mailto:contact@swordlab\.dev/);
    assert.match(await read('products/orna/pricing/index.html'),new RegExp('href="/'+path+'"'));
    assert.match(await read('products/orna/index.html'),new RegExp('href="/'+path+'"'));
    assert.match(await read('index.html'),new RegExp('href="/'+path+'"'));
  }
  const terms=await read('terms/index.html');
  assert.match(terms,/Merchant of Record/);
  assert.match(terms,/https:\/\/www\.paddle\.com\/legal\/buyer-terms/);
  assert.match(terms,/end of the current billing period/);
  for(const policy of [terms,await read('privacy/index.html'),await read('privacy/en/index.html')]){
    assert.match(policy,/Losing Cloud Sync entitlement restricts access but does not by itself delete (?:existing )?cloud data/);
    assert.match(policy,/Restoring an eligible entitlement restores access to remaining cloud data subject to your plan and sync settings/);
    assert.doesNotMatch(policy,/60 (?:continuous )?days|eligible for deletion|pending deletion/i);
  }
  const refunds=await read('refund-policy/index.html');
  assert.match(refunds,/https:\/\/www\.paddle\.com\/legal\/refund-policy/);
  assert.match(refunds,/https:\/\/paddle\.net/);
  assert.match(refunds,/mandatory consumer rights/);
  assert.match(await read('privacy/index.html'),/https:\/\/www\.paddle\.com\/legal\/privacy/);
});

test('all Orna console destinations share aligned decorative navigation icons',async()=>{
  const paths=['/console/orna/','/console/orna/reading/','/console/orna/subscription/','/console/orna/devices/','/console/orna/data/'];
  const icons=['orna-cloud','orna-reader','orna-subscription','orna-devices','orna-data'];
  const labels=['Cloud Sync','Reading','Subscription','Devices','Data Management'];
  for(const path of paths){
    const html=await read(path.slice(1)+'index.html');
    const nav=html.match(/<nav aria-label="Orna settings">([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav,path);
    const links=[...nav.matchAll(/<a class="settings-nav-item" href="([^"]+)"( aria-current="page")?>([\s\S]*?)<\/a>/g)];
    assert.equal(links.length,paths.length,path);
    for(let i=0;i<paths.length;i++){
      assert.equal(links[i][1],paths[i]);
      assert.equal(Boolean(links[i][2]),paths[i]===path);
      assert.equal(links[i][3],'<img src="/assets/'+icons[i]+'.svg" width="18" height="18" alt="">'+labels[i]);
      const svg=await read('assets/'+icons[i]+'.svg');
      assert.match(svg,/viewBox="0 0 24 24"/);
      assert.match(svg,/stroke="#8050C4" stroke-width="2"/);
    }
  }
});
