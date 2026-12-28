import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const source=await readFile(new URL('../public/assets/site.js',import.meta.url),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const user={id:'reader',name:'<script>Reader</script>',email:'private@example.test',emailVerified:true};
function fixture(){
  const guests=[{hidden:false},{hidden:false}], consoleLink={hidden:true}, profile={hidden:true}, name={textContent:'',title:''};
  const attributes={};
  profile.setAttribute=(key,value)=>attributes[key]=value;
  profile.removeAttribute=key=>delete attributes[key];
  profile.querySelector=()=>name;
  const nav={dataset:{},querySelectorAll:()=>guests,querySelector:selector=>selector==='.nav-console'?consoleLink:selector==='.nav-profile'?profile:null};
  const handlers={},requests=[];
  const doc={body:{dataset:{shareSession:'initial'}},visibilityState:'visible',querySelectorAll:selector=>{assert.equal(selector,'[data-orna-download]');return [];},querySelector:selector=>selector==='[data-account-nav]'?nav:null,addEventListener:(event,fn)=>handlers[event]=fn};
  const win={addEventListener:(event,fn)=>handlers[event]=fn};
  const fetch=(url,options)=>new Promise((resolve,reject)=>requests.push({url,options,resolve,reject}));
  runInNewContext(source,{document:doc,window:win,fetch,AbortSignal});
  const respond=(i,body,status=200)=>requests[i].resolve({ok:status>=200&&status<300,json:async()=>body});
  return {win,guests,consoleLink,profile,name,nav,attributes,handlers,requests,doc,respond};
}

test('verified session replaces guest links with console and safe display name; rechecks after tab restore and sign-out',async()=>{
  const f=fixture();
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].url,'/api/auth/get-session');
  assert.equal(f.requests[0].options.credentials,'same-origin');
  assert.equal(f.requests[0].options.cache,'no-store');
  f.respond(0,{user});await flush();
  assert.ok(f.guests.every(link=>link.hidden));
  assert.equal(f.consoleLink.hidden,false);
  assert.equal(f.profile.hidden,false);
  assert.equal(f.name.textContent,user.name);
  assert.equal(f.attributes['aria-label'],'Account: '+user.name);
  assert.equal(f.nav.dataset.sessionState,'signed-in');
  f.handlers.pageshow({persisted:true});f.respond(1,null);await flush();
  assert.ok(f.guests.every(link=>!link.hidden));
  assert.equal(f.consoleLink.hidden,true);
  assert.equal(f.profile.hidden,true);
  assert.equal(f.name.textContent,'');
  assert.equal(f.nav.dataset.sessionState,'guest');
  f.doc.visibilityState='hidden';f.handlers.visibilitychange();assert.equal(f.requests.length,2);
  f.doc.visibilityState='visible';f.handlers.visibilitychange();f.respond(2,{user});await flush();
  assert.equal(f.profile.hidden,false);
});

test('unverified, unavailable and stale responses never expose an old account',async()=>{
  const f=fixture();
  f.handlers.pageshow({persisted:true});
  f.respond(1,null);await flush();f.respond(0,{user});await flush();
  assert.equal(f.profile.hidden,true);
  f.handlers.visibilitychange();f.respond(2,{user:{...user,emailVerified:false}});await flush();
  assert.equal(f.profile.hidden,true);
  f.handlers.visibilitychange();f.respond(3,{user});await flush();
  assert.equal(f.profile.hidden,false);
  f.handlers.visibilitychange();f.requests[4].reject(Error('offline'));await flush();
  assert.equal(f.profile.hidden,true);
  assert.equal(f.name.textContent,'');
  assert.ok(f.guests.every(link=>!link.hidden));
});

test('initial console session is shared in flight only, with independent bodies and fresh restoration',async()=>{
  const f=fixture();
  const initial=f.win.ornaInitialSession();
  assert.equal(f.requests.length,1);
  f.requests[0].resolve(Response.json({user}));
  assert.deepEqual(await (await initial).json(),{user});
  await flush();
  assert.equal(f.name.textContent,user.name);
  assert.equal(f.win.ornaInitialSession,undefined);
  f.handlers.pageshow({persisted:true});
  assert.equal(f.requests.length,2);
  assert.equal(f.win.ornaInitialSession,undefined);
  f.respond(1,null);await flush();
  assert.equal(f.profile.hidden,true);
});

test('an account change invalidates the pending console session and retries fetch fresh data',async()=>{
  const f=fixture();
  const initial=f.win.ornaInitialSession();
  assert.equal(f.win.ornaInitialSession,undefined);
  f.handlers.visibilitychange();
  f.respond(1,null);await flush();
  f.requests[0].resolve(Response.json({user}));
  await assert.rejects(initial,/Session changed/);
  await flush();
  assert.equal(f.profile.hidden,true);
  f.handlers.pageshow({persisted:true});
  f.respond(2,{user});await flush();
  assert.equal(f.name.textContent,user.name);
});

test('only shared presentation assets can skip revalidation on console navigation',async()=>{
  const headers=await readFile(new URL('../public/_headers',import.meta.url),'utf8');
  const rules=headers.trim().split('\n').filter(line=>!line.startsWith('#'));
  const allowed=new Set(['site-i18n-catalog.js','site-i18n.js','site-i18n-page.js','theme.js','site.css','account.css','orna-billing.css','site-copy.mjs']);
  for(let i=0;i<rules.length;i+=2){
    assert.ok(rules[i].startsWith('/assets/')&&allowed.delete(rules[i].slice(8)),rules[i]);
    assert.equal(rules[i+1].trim(),'Cache-Control: public, max-age=300, must-revalidate');
  }
  assert.equal(allowed.size,0);
  for(const path of ['','reading/','devices/','authorizations/','subscription/','data/']){
    const html=await readFile(new URL('../public/console/orna/'+path+'index.html',import.meta.url),'utf8');
    assert.equal(html.match(/src="\/assets\/site.js"/g)?.length,1);
    assert.ok(html.includes('rel="modulepreload" href="/assets/site-copy.mjs"'));
    if(['subscription/','data/'].includes(path)){
      assert.match(html,/<body [^>]*data-share-session="initial"/);
      assert.ok(html.indexOf('src="/assets/site.js"')<html.indexOf('type="module"'));
    }
  }
});
