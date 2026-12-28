import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
const script=await readFile(new URL('../public/assets/orna-early.js',import.meta.url),'utf8');
function load(checkout=false){
  let now=0;
  const calls=[],listeners={},location={pathname:'/console/orna/subscription/'};
  const listen=(key,cb)=>{listeners[key]=cb;};
  const window={addEventListener:listen};
  const document={addEventListener:listen,currentScript:{hasAttribute:()=>checkout}};
  const fetch=async (url,options)=>{calls.push([url,options]);return calls.length;};
  new Function('window','document','location','performance','fetch',script)(window,document,location,{now:()=>now},fetch);
  return {calls,location,listeners,window,advance:()=>{now+=5001;}};
}
const trial='/api/products/orna/billing/v1/trial';
test('consume one initial read once, never reuse across POST, expiry, visibility or supersession',async()=>{
  const f=load();
  assert.deepEqual(f.calls.map(([u])=>u),[trial,'/api/auth/get-session']);
  assert.equal(await f.window.ornaRead(trial),1);
  assert.equal(await f.window.ornaRead(trial),3);
  for(const invalidate of [f=>f.advance(),f=>f.listeners.visibilitychange(),f=>f.window.ornaStartReads(null),f=>f.location.pathname='/other']){
    const x=load();
    invalidate(x);
    assert.equal(await x.window.ornaRead(trial),3);
  }
  const x=load();
  assert.equal(await x.window.ornaRead(trial,{method:'POST'}),3);
  assert.equal(x.calls[2][1].method,'POST');
});
test('only prepare checkout when enabled and never fetch a reveal or mutation',()=>{
  const x=load(true);
  assert.ok(x.calls.some(([p])=>p.endsWith('/checkout')));
  x.window.ornaStartReads('/console/orna/reading/');
  x.window.ornaStartReads('/console/orna/reading/unexpected');
  assert.equal(x.calls.length,4);
  assert.ok(x.calls.at(-1)[0].endsWith('/translation/config'));
  assert.ok(x.calls.every(([,o])=>!o.method&&o.cache==='no-store'&&o.redirect==='error'));
});
test('idle loading waits for the initial network reads to settle',async()=>{
  const x=load();
  assert.equal(typeof x.window.ornaInitialReads?.then,'function');
  assert.equal(await x.window.ornaInitialReads,undefined);
});
