import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/brand-assets.mjs';

test('public update origin exposes only the signed feed and immutable DMG objects',async()=>{
  const hash='a'.repeat(64), key=`orna/macos/releases/${hash}/Orna-Installer-0.0.4.dmg`;
  const seen=[];
  const env={ASSETS:{fetch:async()=>new Response('logo')},DOWNLOADS:{get:async k=>{seen.push(k);return {body:'payload',size:7}},head:async k=>{seen.push(k);return {size:7}}}};
  const fetch=(path,method='GET')=>worker.fetch(new Request('https://assets.swordlab.dev'+path,{method}),env);
  let r=await fetch('/orna/macos/update.json');assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('content-type'),'application/json');
  r=await fetch('/'+key);assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/immutable/);assert.equal(await r.text(),'payload');
  r=await fetch('/'+key,'HEAD');assert.equal(await r.text(),'');assert.equal(r.headers.get('content-length'),'7');
  for(const path of ['/orna/macos/latest.dmg','/orna/macos/releases/evil.dmg','/orna/macos/releases/'+hash+'/secret.txt','/api/account/config'])assert.equal((await fetch(path)).status,404);
  assert.equal((await fetch('/orna/macos/update.json','POST')).status,405);
  assert.deepEqual(seen,['orna/macos/update.json',key,key]);
  assert.equal(await (await fetch('/swordlab-email.png')).text(),'logo');
  env.DOWNLOADS.get=async()=>null;assert.equal((await fetch('/orna/macos/update.json')).status,404);
});
