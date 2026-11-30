import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.mjs';
const url='https://swordlab.dev/api/products/orna/download/macos';
const key='orna/macos/latest.dmg';
const bytes=new Uint8Array([1,2,3,4]);
const metadata={size:bytes.length,httpMetadata:{contentDisposition:'attachment; filename=Orna-Installer-0.0.1.dmg'}};
const bucket={
  async head(k){assert.equal(k,key);return metadata;},
  async get(k){assert.equal(k,key);return {...metadata,body:new Response(bytes).body};}
};
test('download route is public, streams only the known installer and handles HEAD',async()=>{
  const env={DOWNLOADS:bucket};
  const head=await worker.fetch(new Request(url,{method:'HEAD'}),env);
  assert.equal(head.status,200);
  assert.equal(head.headers.get('content-length'),'4');
  assert.equal(await head.text(),'');
  const res=await worker.fetch(new Request(url),env);
  assert.equal(res.status,200);
  assert.equal(res.headers.get('content-type'),'application/x-apple-diskimage');
  assert.equal(res.headers.get('content-disposition'),'attachment; filename=Orna-Installer-0.0.1.dmg');
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()),bytes);
  assert.equal((await worker.fetch(new Request(url,{method:'POST'}),env)).status,405);
  assert.equal((await worker.fetch(new Request(url+'/anything'),env)).status,503);
});
test('missing release or binding fails closed, with no public broken download',async()=>{
  assert.equal((await worker.fetch(new Request(url,{method:'HEAD'}),{DOWNLOADS:{head:async()=>null}})).status,404);
  assert.equal((await worker.fetch(new Request(url),{})).status,503);
  assert.equal((await worker.fetch(new Request(url),{DOWNLOADS:{get:async()=>{throw Error('down')}}})).status,503);
  assert.equal((await worker.fetch(new Request(url),{DOWNLOADS:{get:async()=>({...metadata,httpMetadata:{},body:new Response(bytes).body})}})).status,503);
});
