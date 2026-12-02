import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/brand-assets.mjs';
import {downloadEnv,downloadObject} from './fixtures/download-signing.mjs';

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

test('CRX payloads and profiles redirect to signed R2 URLs; update XML remains stable',async()=>{
 const hash='d'.repeat(64),artifact='orna/crx/releases/'+hash+'/Orna-0.0.57.crx';
 const paths=[artifact,'orna/crx/profiles/Orna-edge.mobileconfig','orna/crx/profiles/Orna-chrome.mobileconfig'];
 const seen=[];let missing=false;
 const env={...downloadEnv,DOWNLOADS:{get:async key=>{seen.push('get:'+key);return {size:3,body:'xml'}},head:async key=>{seen.push('head:'+key);return missing?null:downloadObject(key)}}};
 const request=(key,method='GET',query='')=>worker.fetch(new Request('https://assets.swordlab.dev/'+key+query,{method}),env);
 const feed=await request('orna/crx/update.xml','GET','?x=id%3Dtest');assert.equal(feed.status,200);assert.equal(feed.headers.get('content-type'),'text/xml');assert.equal(await feed.text(),'xml');
 for(const key of paths){
  const urls=[];
  for(const method of ['GET','HEAD']){
   const response=await request(key,method,'?X-Amz-Expires=9999');
   assert.equal(response.status,307);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal(await response.text(),'');
   const location=new URL(response.headers.get('location'));assert.equal(location.origin,'https://'+downloadEnv.ORNA_DOWNLOADS_R2_ACCOUNT_ID+'.r2.cloudflarestorage.com');assert.equal(location.pathname,'/swordlab-downloads/'+key);assert.equal(location.searchParams.get('X-Amz-Expires'),'600');urls.push(location.href);
  }
  assert.notEqual(...urls);
  assert.equal((await request(key,'POST')).status,405);
 }
 assert.deepEqual(seen,['get:orna/crx/update.xml',...paths.flatMap(key=>['head:'+key,'head:'+key])]);
 for(const key of ['orna/crx/latest.crx','orna/crx/releases/'+hash+'/Orna-0.0.57.zip','orna/crx/profiles/Orna-safari.mobileconfig','orna/crx/profiles/private.pem','orna/crx/update.xml.bak'])assert.equal((await request(key)).status,404);
 missing=true;assert.equal((await request(artifact)).status,404);
 missing=false;delete env.ORNA_DOWNLOADS_R2_SECRET_ACCESS_KEY;assert.equal((await request(artifact)).status,503);
 env.ORNA_DOWNLOADS_R2_SECRET_ACCESS_KEY='test-secret';env.DOWNLOADS.head=async key=>({...downloadObject(key),httpMetadata:{contentType:'application/octet-stream'}});
 assert.equal((await request(artifact)).status,503);
});

test('unified Worker dispatches asset hostname before static pages or account handling',async()=>{
 const {default:site}=await import('../src/index.mjs');
 const staticCalls=[],r2Calls=[];
 const env={ASSETS:{fetch:async request=>{staticCalls.push(new URL(request.url).pathname);return new Response('logo',{headers:{'content-type':'image/png'}})}},
 DOWNLOADS:{get:async key=>{r2Calls.push(key);return {size:3,body:'xml'}},head:async key=>{r2Calls.push(key);return {size:3}}}};
 const request=(path,method='GET')=>site.fetch(new Request('https://assets.swordlab.dev'+path,{method}),env);
 for(const path of ['/','/index.html','/account/','/admin','/admin/orna/','/api/account/config','/api/products/orna/install/crx','/assets/site.css','/assets/swordlab-email.png','/private.pem'])assert.equal((await request(path)).status,404,path);
 assert.deepEqual(staticCalls,[]);assert.deepEqual(r2Calls,[]);
 assert.equal((await request('/swordlab-email.png','POST')).status,405);
 assert.deepEqual(staticCalls,[]);
 const logo=await request('/swordlab-email.png');assert.equal(logo.status,200);assert.equal(logo.headers.get('content-type'),'image/png');
 assert.deepEqual(staticCalls,['/assets/swordlab-email.png']);
 const feed=await request('/orna/crx/update.xml');assert.equal(feed.status,200);assert.equal(feed.headers.get('content-type'),'text/xml');
 assert.equal((await request('/orna/crx/update.xml','POST')).status,405);
 assert.deepEqual(r2Calls,['orna/crx/update.xml']);
 const main=await site.fetch(new Request('https://swordlab.dev/'),env);assert.equal(main.status,200);
 assert.deepEqual(staticCalls,['/assets/swordlab-email.png','/']);
});

test('both custom domains share a Worker and all requests enter the host router',async()=>{
 const {readFile,access}=await import('node:fs/promises');
 const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 assert.equal(config.name,'swordlab-website');
 assert.equal(config.assets.run_worker_first,true);
 assert.deepEqual(config.routes,[{pattern:'swordlab.dev',custom_domain:true},{pattern:'assets.swordlab.dev',custom_domain:true}]);
 await assert.rejects(access(new URL('../wrangler.brand-assets.jsonc',import.meta.url)));
 await assert.rejects(access(new URL('../scripts/build-brand-assets.mjs',import.meta.url)));
});
