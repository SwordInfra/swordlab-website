import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {sandboxPageRequest,paddleSandboxBase as root} from '../src/products/orna/paddle-sandbox.mjs';

test('subscription status loads independently of a stalled catalog, which times out and can be retried',async()=>{
  const js=await (await sandboxPageRequest(new Request('https://swordlab.dev'+root+'sandbox.js'),{},null)).text();
  const elements=new Map();
  const element=()=>({disabled:false,hidden:false,textContent:'',events:{},addEventListener(name,fn){this.events[name]=fn;}});
  const by=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
  const buttons=['plus','pro'].map(plan=>({...element(),disabled:true,dataset:{plan}}));
  let catalogCalls=0,statusCalls=0,failStatus=false;
  const timers=new Map();
  let timerId=0;
  const fetch=async(url,options)=>{
    const path=url.slice(root.length);
    if(path==='status'){
      statusCalls++;
      if(failStatus)return new Response('<html>Sign in</html>',{status:403,headers:{'Content-Type':'text/html'}});
      return Response.json({ready:true,checkout:{plan:'plus',requested_plan:'plus',status:'active',effective_plan:'plus',period_end_at:Date.now()+86400000}});
    }
    assert.equal(path,'catalog');catalogCalls++;
    if(catalogCalls>1)return Response.json({plus:{ok:true},pro:{ok:true}});
    return new Promise((resolve,reject)=>options.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));
  };
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  runInNewContext(js,{document:{getElementById:by,querySelectorAll:()=>buttons},fetch,AbortController,Date,Intl,setTimeout:(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)});
  await tick();await tick();
  assert.equal(statusCalls,1,'subscription must not await catalog');
  assert.equal(catalogCalls,1);
  assert.equal(by('state').textContent,'active · PLUS (sandbox only)');
  assert.equal(by('management').hidden,false);
  assert.equal(by('change-plan').textContent,'Upgrade to Pro');
  assert.equal(by('check-catalog').disabled,true);
  assert.ok(buttons.every(b=>b.disabled));
  for(const {fn} of [...timers.values()])fn();
  await tick();await tick();
  assert.match(by('catalog').textContent,/timed out/i);
  assert.equal(by('check-catalog').disabled,false);
  assert.equal(by('state').textContent,'active · PLUS (sandbox only)');
  await by('check-catalog').events.click();
  assert.match(by('catalog').textContent,/PLUS: Verified/);
  assert.equal(statusCalls,1,'catalog retry should not reload status');
  failStatus=true;
  await by('refresh').events.click();
  assert.equal(by('management').hidden,true,'do not offer mutations on stale status');
  assert.match(by('configuration').textContent,/access|sign in/i);
  assert.ok(buttons.every(b=>b.disabled));
  failStatus=false;
  await by('refresh').events.click();
  assert.equal(by('management').hidden,false);
  assert.equal(by('state').textContent,'active · PLUS (sandbox only)');
});
