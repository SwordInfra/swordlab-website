import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccountMessage} from '../public/assets/profile.js';

test('profile success disappears after three seconds; errors and non-profile messages remain',()=>{
  const el={textContent:'',hidden:true,dataset:{}};
  let profile=true,id=0;
  const timers=new Map();
  const message=createAccountMessage(el,()=>profile,{
    schedule(fn,ms){assert.equal(ms,3000);timers.set(++id,fn);return id;},
    cancel(id){timers.delete(id);}
  });
  message('Username updated.','success');
  assert.equal(el.hidden,false);
  assert.equal(timers.size,1);
  timers.get(1)();timers.delete(1);
  assert.equal(el.hidden,true);
  assert.equal(el.textContent,'');
  message('Photo updated.','success');
  message('Unable to update.');
  assert.equal(timers.size,0);
  assert.equal(el.hidden,false);
  assert.equal(el.textContent,'Unable to update.');
  message('Password updated.','success');
  message('Another success.','success');
  assert.equal(timers.size,1);
  timers.get(4)();timers.delete(4);
  assert.equal(el.hidden,true);
  profile=false;
  message('Check your inbox.','success');
  assert.equal(timers.size,0);
  assert.equal(el.hidden,false);
  message('');
  assert.equal(el.hidden,true);
});
