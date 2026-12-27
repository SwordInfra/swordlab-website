import test from 'node:test';
import assert from 'node:assert/strict';
import {signDownload,downloadSigningReady,validDirectDownload} from '../src/products/orna/download-signing.mjs';
const account='a'.repeat(32),hash='b'.repeat(64),key='orna/crx/releases/'+hash+'/Orna-0.0.57.crx';
const env={ORNA_DOWNLOADS_R2_ACCOUNT_ID:account,ORNA_DOWNLOADS_R2_ACCESS_KEY_ID:'test-access',ORNA_DOWNLOADS_R2_SECRET_ACCESS_KEY:'test-secret'};
test('only published CRX and profile keys receive short-lived, method-specific R2 authorization',async()=>{
 assert.ok(downloadSigningReady(env));
 for(const method of ['GET','HEAD']){
  const signed=await signDownload(env,key,method);
  const url=new URL(signed);
  assert.equal(url.origin,'https://'+account+'.r2.cloudflarestorage.com');
  assert.equal(url.pathname,'/swordlab-downloads/'+key);
  assert.equal(url.searchParams.get('X-Amz-Expires'),'600');
  assert.equal(url.searchParams.get('X-Amz-Algorithm'),'AWS4-HMAC-SHA256');
  assert.match(url.searchParams.get('X-Amz-Signature'),/^[a-f0-9]{64}$/);
  assert.ok(validDirectDownload(key));
  assert.ok(!signed.includes('test-secret'));
 }
 assert.notEqual(await signDownload(env,key,'GET'),await signDownload(env,key,'HEAD'));
 assert.ok(await signDownload(env,'orna/crx/profiles/Orna-edge.mobileconfig','GET'));
 const chrome='orna/crx/profiles/Orna-chrome.mobileconfig';
 assert.equal(validDirectDownload(chrome),false);
 assert.equal(new URL(await signDownload(env,chrome)).pathname,'/swordlab-downloads/'+chrome);

 for(const bad of ['orna/crx/update.xml','orna/crx/releases/'+hash+'/private.pem','orna/crx/releases/'+hash+'/Orna-0.0.57.crx?x=1','orna-storage/secret','../private.pem'])await assert.rejects(signDownload(env,bad,'GET'));
 await assert.rejects(signDownload(env,key,'PUT'));
 await assert.rejects(signDownload({...env,ORNA_DOWNLOADS_R2_SECRET_ACCESS_KEY:''},key,'GET'));
});
