import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../src/index.mjs';
import {privatePreviewRequest, previewBase} from '../src/products/orna/private-preview.mjs';
const asset=async path=>new Response(await readFile(new URL('../public'+path+'index.html',import.meta.url),'utf8'));
const env={ASSETS:{fetch:async request=>asset(new URL(request.url).pathname)}};
const req=(path,method='GET')=>new Request('https://swordlab.dev'+path,{method});
const page=async path=>{
  const response=await privatePreviewRequest(req(path),env);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.match(response.headers.get('x-robots-tag'),/noindex/);
  return response.text();
};
test('preview pages and CSS render only from private server routes; commercial actions are inert',async()=>{
  const hub=await page(previewBase);
  for(const name of ['pricing','install','subscription']) assert.ok(hub.includes(previewBase+name+'/'));
  const pricing=await page(previewBase+'pricing/');
  assert.match(pricing,/\$5/);
  assert.match(pricing,/<button[^>]*disabled[^>]*>Get Pro/);
  assert.match(pricing,/href="\/admin\/orna\/preview\/install\/"/);
  const install=await page(previewBase+'install/');
  assert.match(install,/7 days of Orna Pro/);
  assert.doesNotMatch(install,/src="\/assets\/orna-crx-install/);
  const subscription=await page(previewBase+'subscription/');
  assert.match(subscription,/Preview plan/);
  assert.match(subscription,/data-preview-usage/);
  assert.match(subscription,/disabled>Manage plan/);
  assert.doesNotMatch(subscription,/6\.4 \/ 20 GB|328 \/ 1,000/);
  const css=await page(previewBase+'billing.css');
  assert.match(css,/\.billing-plan/);
  assert.equal((await privatePreviewRequest(req(previewBase+'pricing/','POST'),env)).status,405);
  assert.equal((await privatePreviewRequest(req(previewBase+'unknown/'),env)).status,404);
});
test('without Access, commercial preview cannot read public assets or database',async()=>{
  const inaccessible={AUTH_DB:{prepare(){throw Error('must not read');}},ADMIN_ACCESS_TEAM_DOMAIN:'https://example.cloudflareaccess.com',ADMIN_ACCESS_AUD:'a'.repeat(64),ASSETS:{fetch(){throw Error('must not read');}}};
  for(const path of [previewBase,previewBase+'pricing/',previewBase+'install/',previewBase+'subscription/',previewBase+'billing.css',previewBase+'usage']){
    const r=await worker.fetch(req(path),inaccessible,{});
    assert.equal(r.status,403,path);
  }
  const wrongHost=await worker.fetch(new Request('https://preview.example.test'+previewBase),inaccessible,{});
  assert.equal(wrongHost.status,403);
});
