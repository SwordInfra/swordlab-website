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

test('extension signed feed and immutable ZIP are available without exposing other R2 keys',async()=>{
  const hash='b'.repeat(64), key='orna/extension/releases/'+hash+'/Orna-Extension-0.0.9.zip';
  const seen=[];
  const env={DOWNLOADS:{get:async k=>{seen.push(k);return {size:3,body:'zip'}},head:async k=>{seen.push(k);return {size:3}}}};
  const fetch=(path,method='GET')=>worker.fetch(new Request('https://assets.swordlab.dev'+path,{method}),env);
  let r=await fetch('/orna/extension/update.json');assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'application/json');assert.equal(r.headers.get('cache-control'),'no-store');
  r=await fetch('/'+key);assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'application/zip');assert.match(r.headers.get('cache-control'),/immutable/);assert.equal(await r.text(),'zip');
  r=await fetch('/'+key,'HEAD');assert.equal(r.status,200);assert.equal(await r.text(),'');assert.equal(r.headers.get('content-length'),'3');
  for(const path of ['/orna/extension/latest.zip','/orna/extension/releases/'+hash+'/Orna-Installer-0.0.9.zip','/orna/extension/releases/'+hash+'/Orna-Extension-0.0.9.zip.sha256','/orna/extension/releases/abc/Orna-Extension-0.0.9.zip'])assert.equal((await fetch(path)).status,404);
  assert.equal((await fetch('/'+key,'POST')).status,405);
  assert.deepEqual(seen,['orna/extension/update.json',key,key]);
});

test('Windows signed feed and immutable EXE are exposed, not arbitrary R2 keys',async()=>{
  const hash='c'.repeat(64), key='orna/windows/releases/'+hash+'/Orna-Installer-1.0.0.exe';
  const env={DOWNLOADS:{get:async()=>({size:3,body:'exe'}),head:async()=>({size:3})}};
  const fetch=path=>worker.fetch(new Request('https://assets.swordlab.dev'+path),env);
  assert.equal((await fetch('/orna/windows/update.json')).status,200);
  const response=await fetch('/'+key);assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'application/octet-stream');
  assert.match(response.headers.get('cache-control'),/immutable/);
  for(const path of ['/orna/windows/latest.exe','/orna/windows/releases/'+hash+'/bad.exe','/orna/windows/releases/'+hash+'/Orna-Installer-1.0.0.dmg'])assert.equal((await fetch(path)).status,404);
});

test('same-origin browser installer serves only the existing signed extension release objects',async()=>{
 const {default:site}=await import('../src/index.mjs');
 const hash='b'.repeat(64),key='orna/extension/releases/'+hash+'/Orna-Extension-0.0.55.zip';
 const prefix='https://swordlab.dev/api/products/orna/install/';
 const seen=[];
 const env={DOWNLOADS:{get:async k=>{seen.push(k);return {size:3,body:'zip'}},head:async k=>{seen.push(k);return {size:3}}}};
 const call=(path,method='GET')=>site.fetch(new Request(prefix+path,{method}),env);
 assert.equal((await call('update.json')).headers.get('cache-control'),'no-store');
 assert.equal((await call('releases/'+hash+'/Orna-Extension-0.0.55.zip')).headers.get('content-type'),'application/zip');
 assert.equal((await call('releases/'+hash+'/Orna-Extension-0.0.55.zip','HEAD')).headers.get('content-length'),'3');
 assert.equal((await call('update.json','POST')).status,405);
 for(const path of ['latest.zip','releases/'+hash+'/Orna-Installer-0.0.55.zip','releases/'+hash+'/private.txt','macos/latest.dmg'])assert.equal((await call(path)).status,404);
 assert.deepEqual(seen,['orna/extension/update.json',key,key]);
});

test('CRX channel exposes only immutable signed artifacts, update XML and two removable profiles',async()=>{
 const hash='d'.repeat(64),artifact='orna/crx/releases/'+hash+'/Orna-0.0.57.crx';
 const paths=[['orna/crx/update.xml','text/xml','no-store'],[artifact,'application/x-chrome-extension','public, max-age=31536000, immutable'],['orna/crx/profiles/Orna-edge.mobileconfig','application/x-apple-aspen-config','no-store'],['orna/crx/profiles/Orna-chrome.mobileconfig','application/x-apple-aspen-config','no-store']];
 const seen=[];
 const env={DOWNLOADS:{get:async key=>{seen.push(key);return {size:3,body:'crx'}},head:async key=>{seen.push(key);return {size:3}}}};
 const request=(key,method='GET',query='')=>worker.fetch(new Request('https://assets.swordlab.dev/'+key+query,{method}),env);
 for(const [key,mime,cache] of paths){
  const response=await request(key,'GET',key.endsWith('.xml')?'?x=id%3Dtest%26v%3D0.0.56':'');
  assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),mime);
  assert.equal(response.headers.get('cache-control'),cache);assert.equal(response.headers.get('content-length'),'3');
  assert.equal(await response.text(),'crx');
  const head=await request(key,'HEAD');assert.equal(head.status,200);assert.equal(await head.text(),'');
  assert.equal((await request(key,'POST')).status,405);
 }
 assert.deepEqual(seen,paths.flatMap(([key])=>[key,key]));
 for(const key of ['orna/crx/latest.crx','orna/crx/releases/'+hash+'/Orna-0.0.57.zip','orna/crx/releases/abc/Orna-0.0.57.crx','orna/crx/profiles/Orna-safari.mobileconfig','orna/crx/profiles/private.pem','orna/crx/update.xml.bak'])assert.equal((await request(key)).status,404);
 env.DOWNLOADS.get=async()=>null;
 assert.equal((await request('orna/crx/update.xml')).status,404);
});
