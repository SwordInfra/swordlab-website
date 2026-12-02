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
  assert.equal(res.headers.get('content-disposition'),'attachment; filename=Orna-Installer-macOS-0.0.1.dmg');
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

test('website reports the extension version independently of the installer file',async()=>{
  let current='0.0.9';
  const seen=[];
  const env={DOWNLOADS:{head:async k=>{
    seen.push(k);
    if(k==='orna/extension/update.json')return {size:320,httpMetadata:{contentDisposition:'attachment; filename=Orna-Extension-'+current+'.json'}};
    if(k===key)return metadata;
    return null;
  }}};
  const versionURL='https://swordlab.dev/api/products/orna/download/version';
  let r=await worker.fetch(new Request(versionURL),env);
  assert.equal(r.status,200);assert.deepEqual(await r.json(),{version:'0.0.9'});
  assert.equal(r.headers.get('cache-control'),'no-store');
  current='0.0.10';
  r=await worker.fetch(new Request(versionURL),env);
  assert.deepEqual(await r.json(),{version:'0.0.10'});
  r=await worker.fetch(new Request(url,{method:'HEAD'}),env);
  assert.equal(r.headers.get('content-disposition'),'attachment; filename=Orna-Installer-macOS-0.0.1.dmg');
  assert.deepEqual(seen,['orna/extension/update.json','orna/extension/update.json',key]);
  assert.equal((await worker.fetch(new Request(versionURL,{method:'POST'}),env)).status,405);
  assert.equal((await worker.fetch(new Request(versionURL),{DOWNLOADS:{head:async()=>null}})).status,404);
  assert.equal((await worker.fetch(new Request(versionURL),{DOWNLOADS:{head:async()=>({size:3,httpMetadata:{contentDisposition:'attachment; filename=Orna-Installer-1.0.0.dmg'}})}})).status,503);
});

test('Windows download streams only the Windows installer and handles availability independently',async()=>{
  const path='https://swordlab.dev/api/products/orna/download/windows';
  const env={DOWNLOADS:{head:async k=>{assert.equal(k,'orna/windows/latest.exe');return {size:4,httpMetadata:{contentDisposition:'attachment; filename=Orna-Installer-1.0.0.exe'}};},get:async k=>{assert.equal(k,'orna/windows/latest.exe');return {size:4,httpMetadata:{contentDisposition:'attachment; filename=Orna-Installer-1.0.0.exe'},body:new Response(bytes).body};}}};
  const head=await worker.fetch(new Request(path,{method:'HEAD'}),env);
  assert.equal(head.status,200);assert.equal(head.headers.get('content-type'),'application/octet-stream');assert.equal(await head.text(),'');
  const result=await worker.fetch(new Request(path),env);
  assert.equal(result.status,200);assert.equal(result.headers.get('content-disposition'),'attachment; filename=Orna-Installer-Windows-1.0.0.exe');assert.deepEqual(new Uint8Array(await result.arrayBuffer()),bytes);
  assert.equal((await worker.fetch(new Request(path,{method:'POST'}),env)).status,405);
  assert.equal((await worker.fetch(new Request(path),{DOWNLOADS:{get:async()=>null}})).status,404);
  assert.equal((await worker.fetch(new Request(path),{DOWNLOADS:{get:async()=>metadata}})).status,503);
});

test('download filenames accept canonical or legacy metadata but never the wrong platform',async()=>{
  for(const [platform,label,ext,other] of [['macos','macOS','dmg','Windows'],['windows','Windows','exe','macOS']]){
    const path='https://swordlab.dev/api/products/orna/download/'+platform;
    const response=name=>worker.fetch(new Request(path,{method:'HEAD'}),{DOWNLOADS:{head:async()=>({size:4,httpMetadata:{contentDisposition:'attachment; filename='+name}})}});
    for(const name of ['Orna-Installer-1.2.3.'+ext,'Orna-Installer-'+label+'-1.2.3.'+ext]){
      const r=await response(name);
      assert.equal(r.status,200);
      assert.equal(r.headers.get('content-disposition'),'attachment; filename=Orna-Installer-'+label+'-1.2.3.'+ext);
    }
    assert.equal((await response('Orna-Installer-'+other+'-1.2.3.'+ext)).status,503);
  }
});

test('macOS web setup streams only verified setup artifacts and fails closed',async()=>{
 const url='https://swordlab.dev/api/products/orna/download/macos-setup';
 const key='orna/macos/setup/latest.dmg';
 const env={DOWNLOADS:{head:async k=>{assert.equal(k,key);return {size:4,httpMetadata:{contentDisposition:'attachment; filename=Orna-Setup-macOS-1.2.6.dmg'}};},get:async k=>{assert.equal(k,key);return {size:4,httpMetadata:{contentDisposition:'attachment; filename=Orna-Setup-macOS-1.2.6.dmg'},body:new Response(bytes).body};}}};
 const head=await worker.fetch(new Request(url,{method:'HEAD'}),env);
 assert.equal(head.status,200);assert.equal(head.headers.get('content-disposition'),'attachment; filename=Orna-Setup-macOS-1.2.6.dmg');
 const get=await worker.fetch(new Request(url),env);assert.deepEqual(new Uint8Array(await get.arrayBuffer()),bytes);
 assert.equal((await worker.fetch(new Request(url,{method:'HEAD'}),{DOWNLOADS:{head:async()=>null}})).status,404);
 assert.equal((await worker.fetch(new Request(url,{method:'HEAD'}),{DOWNLOADS:{head:async()=>metadata}})).status,503);
});
