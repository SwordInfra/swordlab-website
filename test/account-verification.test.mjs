import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyAccount} from '../public/assets/account-verification.mjs';

function fixture(){
  const messages=[],requests=[];
  let script,options;
  const win={
    location:{search:'',hash:''},
    webkit:{messageHandlers:{accountVerification:{postMessage:value=>messages.push(value)}}},
    async fetch(path,request){
      requests.push([path,request]);
      return {ok:true,json:async()=>({turnstileSiteKey:'fixture'})};
    },
    document:{createElement:()=>({}),head:{append:node=>{script=node;}}},
    turnstile:{render:(id,params)=>{assert.equal(id,'#challenge');options=params;}}
  };
  win.top=win;
  return {win,messages,requests,load(){script.onload();return options;}};
}

test('the widget gets only public config and returns one proof to its host',async()=>{
  const f=fixture();
  await verifyAccount(f.win);
  assert.deepEqual(f.requests,[['/api/account/config',{credentials:'omit',cache:'no-store',redirect:'error'}]]);
  const options=f.load();
  assert.equal(options.sitekey,'fixture');
  options.callback('proof');
  options['expired-callback']();
  options.callback('second');
  assert.deepEqual(f.messages,['proof']);
});

test('no account challenge for an embedded, parameterized or unconnected page',async()=>{
  for(const alter of [w=>w.top={},w=>w.location.search='?a',w=>w.location.hash='#b',w=>delete w.webkit]){
    const f=fixture();
    alter(f.win);
    await verifyAccount(f.win);
    assert.deepEqual(f.requests,[]);
  }
});

test('verification errors never emit error details or a stale token',async()=>{
  const f=fixture();
  await verifyAccount(f.win);
  const widget=f.load();
  widget['error-callback']('private diagnostic');
  widget.callback('late');
  assert.deepEqual(f.messages,['']);
  const broken=fixture();
  broken.win.fetch=async()=>{throw new Error('offline');};
  await verifyAccount(broken.win);
  assert.deepEqual(broken.messages,['']);
});
