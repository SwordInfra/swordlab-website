import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCrxUpdate,validCrxRelease,detectCrxBrowser,probeCrx,verifyCrxUntil,validProfileDownload} from '../public/assets/orna-crx-install.js';
import {crxInstallRelease} from '../src/products/orna/crx-install.mjs';
import {downloadEnv,downloadObject} from './fixtures/download-signing.mjs';
const id='a'.repeat(32),version='0.0.57',hash='b'.repeat(64);
const asset='https://assets.swordlab.dev/orna/crx/releases/'+hash+'/Orna-'+version+'.crx';
const xml='<?xml version="1.0" encoding="UTF-8"?>\n<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+id+'"><updatecheck codebase="'+asset+'" version="'+version+'"/></app></gupdate>\n';
const release={id,version,url:asset};
const ua='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36';
test('strict update XML requires the pinned identity and immutable official URL',()=>{
 assert.deepEqual(parseCrxUpdate(xml,id),release);assert.equal(validCrxRelease(release),true);
 for(const bad of [xml.replace(id,'c'.repeat(32)),xml.replace('assets.swordlab.dev','evil.example'),xml.replace('0.0.57.crx','0.0.56.crx'),xml.replace('</gupdate>','<app/></gupdate>'),'<!DOCTYPE x>'+xml])assert.equal(parseCrxUpdate(bad,id),null);
 for(const bad of [{...release,url:asset+'?other=1'},{...release,version:'0.0.56'},{...release,id:'bad'}])assert.equal(validCrxRelease(bad),false);
});
test('only supported Mac browser is eligible',()=>{
 assert.equal(detectCrxBrowser(ua),'chrome');assert.equal(detectCrxBrowser(ua+' Edg/158.0.0.0'),'edge');
 for(const bad of [ua+' OPR/158',ua.replace('Macintosh','Windows NT'),ua.replace('Chrome/158.0.0.0','Version/18.0'),ua+' EdgA/158'])assert.equal(detectCrxBrowser(bad),null);
});
test('release endpoint requires cutover, pinned identity and complete artifacts',async()=>{
 const paths=[];let missing=false,feed=xml;
 const env={...downloadEnv,ORNA_CRX_INSTALL_ENABLED:'true',ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{
  get:async key=>({size:Buffer.byteLength(feed),body:feed,text:async()=>feed}),
  head:async key=>{paths.push(key);return missing&&key.includes('chrome.mobileconfig')?null:downloadObject(key);}
 }};
 const req=new Request('https://swordlab.dev/api/products/orna/install/crx');
 assert.equal((await crxInstallRelease(req,{...env,ORNA_CRX_INSTALL_ENABLED:undefined})).status,404);
 assert.equal((await crxInstallRelease(req,{...env,ORNA_CRX_EXTENSION_ID:'bad'})).status,503);
 assert.equal((await crxInstallRelease(req,{...env,ORNA_DOWNLOADS_R2_SECRET_ACCESS_KEY:''})).status,503);
 const ok=await crxInstallRelease(req,env);assert.equal(ok.status,200);assert.deepEqual(await ok.json(),release);assert.equal(ok.headers.get('cache-control'),'no-store');
 assert.deepEqual(paths.sort(),['orna/crx/profiles/Orna-chrome.mobileconfig','orna/crx/profiles/Orna-edge.mobileconfig','orna/crx/releases/'+hash+'/Orna-'+version+'.crx'].sort());
 missing=true;assert.equal((await crxInstallRelease(req,env)).status,503);
 missing=false;feed=xml.replace(id,'c'.repeat(32));assert.equal((await crxInstallRelease(req,env)).status,503);
 assert.equal((await crxInstallRelease(new Request(req.url,{method:'POST'}),env)).status,405);
});
test('only exact CRX handshake confirms installation; older and newer versions are distinct',async()=>{
 const reply={ready:true,id,channel:'crx',browser:'edge',version};
 const api=r=>({runtime:{sendMessage:(actual,msg,cb)=>{assert.equal(actual,id);assert.deepEqual(msg,{type:'orna-crx-install-status'});cb(r);}}});
 assert.deepEqual(await probeCrx(api(reply),'edge',release),{status:'verified',version});
 assert.deepEqual(await probeCrx(api({...reply,version:'0.0.56'}),'edge',release),{status:'outdated',version:'0.0.56'});
 assert.deepEqual(await probeCrx(api({...reply,version:'0.0.58'}),'edge',release),{status:'newer',version:'0.0.58'});
 for(const bad of [{...reply,ready:false},{...reply,id:'c'.repeat(32)},{...reply,channel:'legacy'},{...reply,browser:'chrome'},{...reply,version:'invalid'}])assert.equal((await probeCrx(api(bad),'edge',release)).status,'missing');
 assert.equal((await probeCrx({},'edge',release)).status,'missing');
 assert.equal((await probeCrx({runtime:{sendMessage(){}}},'edge',release,{timeout:5})).status,'missing');
});
test('bounded verification waits for runtime, preserves version mismatch, aborts stale attempts',async()=>{
 let n=0;
 assert.deepEqual(await verifyCrxUntil(async()=>++n===3?{status:'verified',version}:{status:'missing'},{attempts:3,pause:async()=>{}}),{status:'verified',version});
 assert.deepEqual(await verifyCrxUntil(async()=>({status:'outdated',version:'0.0.56'}),{attempts:2,pause:async()=>{}}),{status:'outdated',version:'0.0.56'});
 assert.deepEqual(await verifyCrxUntil(async()=>({status:'missing'}),{attempts:2,pause:async()=>{}}),{status:'missing'});
 assert.deepEqual(await verifyCrxUntil(()=>assert.fail('stale attempt'),{active:()=>false}),{status:'cancelled'});
});

test('same-origin profile authorization signs only the selected browser object and never streams it',async()=>{
 const {default:site}=await import('../src/index.mjs');
 const seen=[];
 const env={...downloadEnv,ORNA_CRX_INSTALL_ENABLED:'true',ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{
  get:async key=>{seen.push(key);assert.equal(key,'orna/crx/update.xml');return {size:Buffer.byteLength(xml),text:async()=>xml};},
  head:async key=>downloadObject(key)
 }};
 const url='https://swordlab.dev/api/products/orna/install/crx';
 for(const b of ['edge','chrome']){
  const result=await site.fetch(new Request(url+'/profile/'+b),env);
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'no-store');
  const {url:direct}=await result.json();
  assert.equal(validProfileDownload(direct,b),true);
  assert.equal(validProfileDownload(direct,b==='edge'?'chrome':'edge'),false);
  assert.equal(validProfileDownload(direct.replace('r2.cloudflarestorage.com','evil.example'),b),false);
 }
 assert.deepEqual(seen,['orna/crx/update.xml','orna/crx/update.xml']);
 seen.length=0;
 assert.equal((await site.fetch(new Request(url+'/profile/safari'),env)).status,404);
 assert.deepEqual(seen,[]);
 assert.equal((await site.fetch(new Request(url+'/profile/edge'),{...env,ORNA_CRX_INSTALL_ENABLED:'false'})).status,404);
});
