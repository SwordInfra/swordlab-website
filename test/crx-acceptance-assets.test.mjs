import test from 'node:test';
import assert from 'node:assert/strict';
import site from '../src/index.mjs';
import {downloadEnv,downloadObject} from './fixtures/download-signing.mjs';
const prefix='orna/crx-ci/'+'a'.repeat(32)+'/';
const crx='Orna-0.0.57.crx',profile='Orna-edge.mobileconfig';
const fixture={initial:'0.0.57',browser:'edge'};
test('test-only fixture namespace serves a fixed install page and XML and authorizes exact CRX and profile objects',async()=>{
 const seen=[];
 const env={...downloadEnv,DOWNLOADS:{
  get:async key=>{seen.push('get:'+key);return key===prefix+'install.json'?{size:64,text:async()=>JSON.stringify(fixture)}:{size:3,body:'xml'}},
  head:async key=>{seen.push('head:'+key);return downloadObject(key)}
 }};
 const request=(path,method='GET')=>site.fetch(new Request('https://assets.swordlab.dev/'+path,{method}),env);
 const page=await site.fetch(new Request('https://swordlab.dev/products/orna/download/ci/'+'a'.repeat(32)+'/'),env);assert.equal(page.status,200);assert.match(await page.text(),/id="install" referrerpolicy="no-referrer-when-downgrade" href="https:\/\/assets\.swordlab\.dev\/orna\/crx-ci\/[a-f0-9]{32}\/Orna-0\.0\.57\.crx"/);
 assert.equal((await request(prefix)).status,404);
 assert.equal((await request(prefix+'update.xml')).headers.get('content-type'),'text/xml');
 for(const name of [crx,profile]){
  const response=await request(prefix+name);assert.equal(response.status,307);assert.equal(new URL(response.headers.get('location')).pathname,'/swordlab-downloads/'+prefix+name);
 }
 for(const path of [prefix+'private.pem',prefix+'install.json',prefix+'other.xml',prefix+'Orna-0.0.57.zip','orna/crx-ci/not-a-run/'+crx])assert.equal((await request(path)).status,404);
 assert.equal((await request(prefix+crx,'PUT')).status,405);
 assert.deepEqual(seen,['get:'+prefix+'install.json','get:'+prefix+'update.xml','head:'+prefix+crx,'head:'+prefix+profile]);
});
test('fixture pages reject unsafe metadata and never open general-purpose signing',async()=>{
 const env={...downloadEnv,DOWNLOADS:{get:async()=>({size:50,text:async()=>JSON.stringify({initial:'"><script>',browser:'edge'})}),head:async()=>null}};
 const page=await site.fetch(new Request('https://swordlab.dev/products/orna/download/ci/'+'a'.repeat(32)+'/'),env);assert.equal(page.status,503);
 const missing=await site.fetch(new Request('https://assets.swordlab.dev/'+prefix+crx),env);assert.equal(missing.status,404);
});
