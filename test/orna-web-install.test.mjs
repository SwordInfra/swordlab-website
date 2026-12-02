import test from 'node:test';
import assert from 'node:assert/strict';
import {isWebInstallAvailable,verifyInstallation,browserFromUA,isMacEdge,EXTENSION_ID} from '../public/assets/orna-install.js';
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
 assert.equal(browserFromUA('Macintosh Safari/605'),null);
});

test('browser-native installation requires the exact signed release version and Edge identity',async()=>{
 const reply={ready:true,version:'0.0.55',browser:'edge'};
 const api={runtime:{sendMessage:(id,msg,cb)=>{assert.equal(id,EXTENSION_ID);assert.deepEqual(msg,{type:'orna-browser-install-status'});cb(reply);}}};
 assert.deepEqual(await verifyInstallation(api,'edge',{expectedVersion:'0.0.55'}),{version:'0.0.55',browser:'edge'});
 assert.equal(await verifyInstallation(api,'edge',{expectedVersion:'0.0.56'}),null);
 assert.equal(await verifyInstallation(api,'chrome',{expectedVersion:'0.0.55'}),null);
 assert.equal(isMacEdge('Macintosh Chrome/150 Edg/150'),true);
 for(const ua of ['Macintosh Chrome/150','Windows Chrome/150 Edg/150','Macintosh Safari/605','iPhone EdgiOS/150'])assert.equal(isMacEdge(ua),false);
});

test('receipt-aware installation confirmation includes the exact local token',async()=>{
 const token='00000000-0000-4000-8000-000000000000';
 let sent;
 const api={runtime:{sendMessage:(_id,msg,cb)=>{sent=msg;cb({ready:true,version:'0.0.56',browser:'edge'});}}};
 assert.deepEqual(await verifyInstallation(api,'edge',{expectedVersion:'0.0.56',token}),{version:'0.0.56',browser:'edge'});
 assert.deepEqual(sent,{type:'orna-browser-install-status',token});
});
