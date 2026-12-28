import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {initializePaddle} from '../public/assets/orna-retain.js';

test('the shared console has unique content IDs, including outside dialogs',async()=>{
  const ids=new Set();
  for(const path of ['','reading/','subscription/','devices/','authorizations/','data/']){
    const html=await readFile(new URL('../public/console/orna/'+path+'index.html',import.meta.url),'utf8');
    assert.ok(html.includes('src="/assets/orna-console.mjs"'));
    const body=html.slice(html.indexOf('<main'));
    for(const [,id] of body.matchAll(/\sid="([^"]+)"/g)){
      assert.ok(!ids.has(id),'duplicate panel id '+id);
      ids.add(id);
    }
  }
});

test('switching from Retain to billing keeps one SDK and routes checkout events only to its owner',()=>{
  let initializations=0,notify,received;
  const sdk={Initialize(options){initializations++;notify=options.eventCallback;}};
  const init={token:'live_fixture',pwCustomer:{id:'ctm_owner'}};
  initializePaddle(sdk,init);
  initializePaddle(sdk,init,event=>{received=event;});
  assert.throws(()=>initializePaddle(sdk,{...init,pwCustomer:{id:'ctm_other'}},()=>assert.fail()),/identity changed/);
  notify('checkout.completed');
  assert.equal(received,'checkout.completed');
  assert.equal(initializations,1);
});
