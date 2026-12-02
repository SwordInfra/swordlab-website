import test from 'node:test';
import assert from 'node:assert/strict';
import {isWebInstallAvailable,verifyInstallation,browserFromUA,EXTENSION_ID} from '../public/assets/orna-install.js';
test('offer web setup only with both published artifacts and the verification-capable extension',async()=>{
 const setup=new Response(null,{headers:{'content-type':'application/x-apple-diskimage'}});
 assert.equal(isWebInstallAvailable(setup,'0.0.53'),true);
 assert.equal(isWebInstallAvailable(setup,'0.0.52'),false);
 assert.equal(isWebInstallAvailable(new Response(null,{status:404}),'0.0.53'),false);
 assert.equal(isWebInstallAvailable(setup,'bad'),false);
});
test('only a matching browser and verified runtime version completes setup',async()=>{
 const chrome={runtime:{sendMessage:(id,msg,cb)=>{assert.equal(id,EXTENSION_ID);assert.deepEqual(msg,{type:'orna-install-status'});cb({ready:true,version:'0.0.53',browser:'chrome'});}}};
 assert.equal((await verifyInstallation(chrome,'chrome')).version,'0.0.53');
 assert.equal(await verifyInstallation(chrome,'edge'),null);
 assert.equal(await verifyInstallation(undefined,'chrome'),null);
 for(const reply of [{ready:false,version:'0.0.53',browser:'chrome'},{ready:true,version:'0.0.52',browser:'chrome'}]){
  assert.equal(await verifyInstallation({runtime:{sendMessage:(_id,_msg,cb)=>cb(reply)}},'chrome'),null);
 }
 assert.equal(browserFromUA('Macintosh Chrome/150 Edg/150'),'edge');
 assert.equal(browserFromUA('Macintosh Chrome/150'),'chrome');
 assert.equal(browserFromUA('Macintosh Safari/605'),'chrome');
});
