import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initCrxInstall,fetchCrxRelease,ORNA_CRX_ID,windowsAuthorizationFile} from '../public/assets/orna-crx-install.js';

const html=readFileSync(new URL('../public/products/orna/download/index.html',import.meta.url),'utf8');
const release={id:'hmbfclcffagnfncehlkdmfmiocdnkkge',version:'0.0.64',url:'https://assets.swordlab.dev/orna/crx/releases/'+'b'.repeat(64)+'/Orna-0.0.64.crx'};
const profile='https://'+'c'.repeat(32)+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/profiles/Orna-edge.mobileconfig?X-Amz-Signature='+'d'.repeat(64)+'&X-Amz-Expires=600';
const storageKey='orna-crx-install-v1';
function element(dataset={}){
 const listeners={};
 return {dataset,hidden:false,classList:{toggle(){}},querySelector:()=>({focus(){}}),setAttribute(){},removeAttribute(name){delete this[name];},focus(){},remove(){},
  addEventListener:(name,fn)=>{listeners[name]=fn;},click:()=>listeners.click?.({preventDefault(){}})};
}
async function wizard(storage=new Map(),runtime,{fetchRelease,beforeComplete,platform="macos",browser="edge",search="",localStorage=new Map()}={}){
 const ids=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],element()]));
 const steps=[...html.matchAll(/data-crx-step="([^"]+)"/g)].map(m=>element({crxStep:m[1]}));
 const controls=[];
 for(const [i,m] of [...html.matchAll(/data-crx-step="([^"]+)"/g)].entries()){
  const section=html.slice(m.index,[...html.matchAll(/data-crx-step="([^"]+)"/g)][i+1]?.index);
  for(const b of section.matchAll(/<button\b[^>]*data-crx-go="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g))
   controls.push({step:m[1],label:b[2],el:element({crxGo:b[1]})});
 }
 const root=element({state:'loading'});
 root.querySelectorAll=selector=>({
  '[data-crx-step]':steps,
  '[data-crx-go]':controls.map(c=>c.el),
  '[data-crx-progress]':[element({crxProgress:'1'}),element({crxProgress:'2'})],
  '[data-browser-name]':[]
 }[selector]);
 const doc={querySelector:()=>root,getElementById:id=>ids.get(id),createElement:()=>element(),body:{append(){}}};
 const selected=browser==='chrome'?{...release,install_url:'/products/orna/download/chrome/package.crx'}:release;
 const metadata=platform==='windows'?{...selected,account:'c'.repeat(32),...(browser==='chrome'?{browser}:{})}:selected;
 const navigations=[];
 const win={chrome:runtime?{runtime}:undefined,navigator:{userAgent:'Mozilla/5.0 ('+(platform==='windows'?'Windows NT 10.0':'Macintosh')+') '+(browser==='chrome'?'Chrome/158.0.0.0':'Edg/158.0.0.0')},location:{search,hash:'',pathname:'/products/orna/download/',replace:url=>navigations.push(url)},history:{replaceState(){}},
  URL:{createObjectURL:()=> 'blob:authorization',revokeObjectURL(){}},Blob,setTimeout:fn=>fn(),
  sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  localStorage:{getItem:k=>localStorage.get(k)??null,setItem:(k,v)=>localStorage.set(k,v),removeItem:k=>localStorage.delete(k)},
  fetch:async url=>url.endsWith('/windows/authorize.cmd')?new Response(windowsAuthorizationFile(metadata,'apply'),{headers:{'content-type':'application/octet-stream','content-disposition':'attachment; filename="Orna-authorize.cmd"'}}):url.endsWith('/profile/'+browser)?{ok:true,json:async()=>({url:profile.replace('Orna-edge','Orna-'+browser)})}:fetchRelease?fetchRelease():{ok:true,json:async()=>metadata}};
 const pending=initCrxInstall(doc,win);
 const view={storage,navigations,state:()=>root.dataset.state,restartLabel:()=>ids.get('crx-policy-continue-label').textContent,download:()=>ids.get('crx-download-profile').click(),
  install:()=>ids.get('crx-install-link').click(),
  link:()=>ids.get('crx-install-link'),
  getStarted:()=>ids.get('crx-get-started').click(),openError:()=>ids.get('crx-open-error').hidden,
  checkOpen:()=>ids.get('crx-check-open').click(),checkTitle:()=>ids.get('crx-loading-title').textContent,checkOpenHidden:()=>ids.get('crx-check-open').hidden,updateHidden:()=>ids.get('crx-open-update').hidden,doneHidden:()=>ids.get('crx-get-started').hidden,
  openUpdate:()=>ids.get('crx-open-update').click(),updateError:()=>ids.get('crx-update-open-error').hidden,updateTitle:()=>ids.get('crx-mismatch-title').textContent,updateText:()=>ids.get('crx-mismatch-text').textContent,updateAction:()=>ids.get('crx-open-update-label').textContent,legacyNote:()=>ids.get('crx-update-legacy').hidden,
  title:()=>ids.get('crx-done-title').textContent,action:()=>ids.get('crx-get-started-label').textContent,progressHidden:()=>ids.get('crx-progress').hidden,installedVersion:()=>ids.get('crx-installed-version').textContent,
  updateStatus:()=>ids.get('crx-installed-update-status')?.textContent,
  go(label){const c=controls.find(c=>c.step===root.dataset.state&&c.label.includes(label));assert.ok(c,'button '+label+' on '+root.dataset.state);return c.el.click();}};
 if(beforeComplete)await beforeComplete(view);
 await pending;return view;
}

test('skipping authorization returns directly to Authorize Orna',async()=>{
 const w=await wizard();
 assert.equal(w.state(),'download');
 w.go('Skip this step');assert.equal(w.state(),'policy');
 w.go('Policies are ready');assert.equal(w.state(),'install');
 w.go('Back');assert.equal(w.state(),'policy');
 w.go('Back');assert.equal(w.state(),'download');
});
test('normal authorization returns to the profile instructions, then to Authorize Orna',async()=>{
 const w=await wizard();
 await w.download();assert.equal(w.state(),'approve');
 w.go('Next');assert.equal(w.state(),'policy');
 w.go('Policies are ready');assert.equal(w.state(),'install');
 w.go('Back');assert.equal(w.state(),'policy');
 w.go('Back');assert.equal(w.state(),'approve');
 w.go('Back');assert.equal(w.state(),'download');
 w.go('Skip this step');w.go('Back');assert.equal(w.state(),'download');
});
test('refresh preserves the actual authorization path for both routes',async()=>{
 for(const skipped of [true,false]){
  const w=await wizard();
  if(skipped)w.go('Skip this step');else{await w.download();w.go('Next');}
  assert.equal(w.state(),'policy');w.go('Policies are ready');
  const resumed=await wizard(w.storage);assert.equal(resumed.state(),'install');
  resumed.go('Back');assert.equal(resumed.state(),'policy');
  resumed.go('Back');assert.equal(resumed.state(),skipped?'download':'approve');
 }
});
test('verification Back preserves the authorization path across refresh',async()=>{
 for(const skipped of [true,false]){
  const w=await wizard();
  if(skipped)w.go('Skip this step');else{await w.download();w.go('Next');}
  assert.equal(w.state(),'policy');w.go('Policies are ready');
  w.install();assert.equal(w.state(),'verify');
  const resumed=await wizard(w.storage);assert.equal(resumed.state(),'verify');
  resumed.go('Back');assert.equal(resumed.state(),'install');
  resumed.go('Back');assert.equal(resumed.state(),'policy');
  resumed.go('Back');assert.equal(resumed.state(),skipped?'download':'approve');
  w.go('Back');
 }
});
test('legacy install session with unknown authorization path returns to Authorize Orna',async()=>{
 const w=await wizard(new Map([[storageKey,JSON.stringify({state:'install',browser:'edge',id:release.id,version:release.version})]]));
 assert.equal(w.state(),'download');
});
test('failed verification can retry or return to the actual authorization screen',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const skipped of [true,false]){
  const w=await wizard();
  if(skipped)w.go('Skip this step');else{await w.download();w.go('Next');}
  assert.equal(w.state(),'policy');w.go('Policies are ready');
  w.install();
  for(let i=0;i<20;i++){
   await new Promise(r=>setImmediate(r));
   t.mock.timers.tick(1000);
  }
  await new Promise(r=>setImmediate(r));
  assert.equal(w.state(),'error');
  w.go('Try again');assert.equal(w.state(),'policy');w.go('Policies are ready');assert.equal(w.state(),'install');
  w.install();
  for(let i=0;i<20;i++){
   await new Promise(r=>setImmediate(r));
   t.mock.timers.tick(1000);
  }
  await new Promise(r=>setImmediate(r));
  assert.equal(w.state(),'error');
  w.go('Back');assert.equal(w.state(),skipped?'download':'approve');
 }
});

test('Get started opens the installed extension rather than documentation',async()=>{
 const calls=[];
 let openReply={opened:true};
 const runtime={sendMessage(id,message,reply){
  calls.push({id,type:message.type});
  reply(message.type==='orna-crx-install-status'?{ready:true,version:release.version,browser:'edge',id:release.id,channel:'crx'}:openReply);
 }};
 const w=await wizard(new Map(),runtime);
 assert.equal(w.state(),'done');
 await w.getStarted();
 assert.deepEqual(calls.at(-1),{id:release.id,type:'orna-crx-open-library'});
 assert.equal(w.openError(),true);
 openReply={ready:false};
 await w.getStarted();
 assert.equal(w.state(),'done');
 assert.equal(w.openError(),false);
});


test('revisiting the page shows an already installed view, not the install wizard',async()=>{
 const runtime={sendMessage(id,message,reply){reply({ready:true,version:release.version,browser:'edge',id:release.id,channel:'crx'});}};
 const w=await wizard(new Map(),runtime);
 assert.equal(w.state(),'done');
 assert.equal(w.title(),'Orna is installed');
 assert.equal(w.action(),'Open Orna');
 assert.equal(w.progressHidden(),true);
 assert.equal(w.installedVersion(),'Version '+release.version+' · Verified');
});

test('resuming an in-flight installation retains the first-install success view',async()=>{
 const runtime={sendMessage(id,message,reply){reply({ready:true,version:release.version,browser:'edge',id:release.id,channel:'crx'});}};
 const storage=new Map([[storageKey,JSON.stringify({state:'verify',browser:'edge',platform:'macos',id:release.id,version:release.version})]]);
 const w=await wizard(storage,runtime);
 assert.equal(w.state(),'done');
 assert.equal(w.title(),'You’re all set!');
 assert.equal(w.action(),'Get started');
 assert.equal(w.progressHidden(),false);
});


test('outdated installation directs users to Orna Software Update and opens the extension',async()=>{
 const calls=[];
 let openReply={opened:true};
 const runtime={sendMessage(id,message,reply){
  calls.push({id,type:message.type});
  reply(message.type==='orna-crx-install-status'?{ready:true,version:'0.0.61',browser:'edge',id:release.id,channel:'crx'}:openReply);
 }};
 const w=await wizard(new Map(),runtime);
 assert.equal(w.state(),'mismatch');
 assert.equal(w.updateTitle(),'An update is available');
 assert.match(w.updateText(),/Installed: 0.0.61 · Available: 0.0.64/);
 assert.match(w.updateText(),/Settings → Software Update/);
 assert.equal(w.updateAction(),'Open Orna to update');
 assert.equal(w.progressHidden(),true);
 assert.equal(w.legacyNote(),true);
 await w.openUpdate();
 assert.deepEqual(calls.at(-1),{id:release.id,type:'orna-crx-open-library'});
 assert.equal(w.updateError(),true);
 openReply={ready:false};
 await w.openUpdate();
 assert.equal(w.updateError(),false);
 assert.equal(w.state(),'mismatch');
});

test('newer installation opens Orna without prompting a downgrade or update',async()=>{
 const calls=[];
 const runtime={sendMessage(id,message,reply){
  calls.push(message.type);
  reply(message.type==='orna-crx-install-status'?{ready:true,version:'0.0.65',browser:'edge',id:release.id,channel:'crx'}:{opened:true});
 }};
 const w=await wizard(new Map(),runtime);
 assert.equal(w.state(),'mismatch');
 assert.equal(w.updateTitle(),'A newer version is installed');
 assert.equal(w.updateAction(),'Open Orna');
 assert.doesNotMatch(w.updateText(),/Software Update|Check again/);
 assert.equal(w.legacyNote(),true);
 assert.equal(w.progressHidden(),true);
 await w.openUpdate();
 assert.equal(calls.at(-1),'orna-crx-open-library');
});

test('authorization cannot open the CRX before the separate policy readiness confirmation',async()=>{
 const w=await wizard();
 await w.download();w.go('Next');
 assert.equal(w.state(),'policy');
 assert.equal(w.link().href,undefined);
 w.install();assert.equal(w.state(),'policy');
 const resumed=await wizard(w.storage);assert.equal(resumed.state(),'policy');
 resumed.go('Policies are ready');assert.equal(resumed.state(),'install');
 assert.equal(resumed.link().href,release.url);
 resumed.go('Back');assert.equal(resumed.state(),'policy');
 assert.equal(resumed.link().href,undefined);
});
test('pre-fix saved install must go through policy refresh instead of bypassing it',async()=>{
 const w=await wizard(new Map([[storageKey,JSON.stringify({state:'install',browser:'edge',platform:'macos',id:release.id,version:release.version,authorizationFrom:'approve'})]]));
 assert.equal(w.state(),'policy');w.go('Back');assert.equal(w.state(),'approve');
});

test('installed Orna is usable immediately even while the release API is pending',async()=>{
 let complete;const calls=[];
 const response=new Promise(r=>complete=r);
 const runtime={sendMessage(id,msg,reply){calls.push(msg.type);reply(msg.type==='orna-crx-open-library'?{opened:true}:{ready:true,id:release.id,version:release.version,browser:'edge',channel:'crx'});}};
 const w=await wizard(new Map(),runtime,{fetchRelease:()=>response,beforeComplete:async view=>{
  await new Promise(r=>setImmediate(r));
  try{assert.equal(view.state(),'loading');assert.equal(view.checkTitle(),'Checking for updates…');assert.equal(view.checkOpenHidden(),false);await view.checkOpen();assert.equal(calls.at(-1),'orna-crx-open-library');}
  finally{complete({ok:true,json:async()=>release});}
 }});
 assert.equal(w.state(),'done');
});
test('release API failure never hides a verified installed extension',async()=>{
 const runtime={sendMessage(id,msg,reply){reply(msg.type==='orna-crx-open-library'?{opened:true}:{ready:true,id:release.id,version:release.version,browser:'edge',channel:'crx'});}};
 const w=await wizard(new Map(),runtime,{fetchRelease:async()=>({ok:false})});
 assert.equal(w.state(),'done');assert.match(w.updateStatus(),/Unable to check for updates/);await w.getStarted();assert.equal(w.openError(),true);
 const missing=await wizard(new Map(),undefined,{fetchRelease:async()=>({ok:false})});assert.equal(missing.state(),'unavailable');
});


test('release check has a hard deadline including a stalled body and pins the production identity',async()=>{
 let signal;
 const pending=fetchCrxRelease(async(_url,options)=>{signal=options.signal;return {ok:true,json:()=>new Promise(()=>{})};},false,{timeout:10});
 assert.equal(await pending,null);assert.equal(signal.aborted,true);
 assert.equal(await fetchCrxRelease(async()=>({ok:true,json:async()=>({...release,id:'b'.repeat(32)})}),false),null);
 assert.equal(release.id,ORNA_CRX_ID);
 const config=readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8');
 assert.equal(config.match(/"ORNA_CRX_EXTENSION_ID":\s*"([a-p]{32})"/)?.[1],ORNA_CRX_ID);
});


test('0.0.58 never sends unsupported open message; 0.0.59 has no Software Update either',async()=>{
 for(const version of ['0.0.58','0.0.59']){
  const calls=[];
  const runtime={sendMessage(id,msg,reply){calls.push(msg.type);reply({ready:true,id:release.id,version,browser:'edge',channel:'crx'});}};
  const w=await wizard(new Map(),runtime);
  assert.equal(w.state(),'mismatch');assert.equal(w.updateHidden(),true);
  assert.equal(w.legacyNote(),false);assert.doesNotMatch(w.updateText(),/Software Update/);
  await w.openUpdate();assert.deepEqual(calls,['orna-crx-install-status']);
 }
});
test('delayed newer release goes directly from checking to mismatch without success flash',async()=>{
 let complete;
 const response=new Promise(r=>complete=r);
 const runtime={sendMessage(id,msg,reply){reply({ready:true,id:release.id,version:'0.0.58',browser:'edge',channel:'crx'});}};
 const w=await wizard(new Map(),runtime,{fetchRelease:()=>response,beforeComplete:async view=>{
  await new Promise(r=>setImmediate(r));
  try{assert.equal(view.state(),'loading');assert.equal(view.checkTitle(),'Checking for updates…');assert.equal(view.checkOpenHidden(),true);}
  finally{complete({ok:true,json:async()=>release});}
 }});
 assert.equal(w.state(),'mismatch');assert.equal(w.updateHidden(),true);
});


test('new versions open Software Update directly, not My Records',async()=>{
 const calls=[];
 const runtime={sendMessage(id,msg,reply){calls.push(msg.type);reply(msg.type==='orna-crx-install-status'?{ready:true,id:release.id,version:'0.0.63',browser:'edge',channel:'crx'}:{opened:true});}};
 const w=await wizard(new Map(),runtime);
 assert.equal(w.state(),'mismatch');assert.equal(w.updateHidden(),false);
 await w.openUpdate();assert.deepEqual(calls,['orna-crx-install-status','orna-crx-open-update']);
 assert.equal(w.updateError(),true);
});

test('Windows authorization and skip advance straight to native install; back and refresh preserve the source',async()=>{
 for(const skipped of [false,true]){
  const w=await wizard(new Map(),undefined,{platform:'windows'});
  if(skipped)w.go('Skip this step');else{await w.download();assert.equal(w.state(),'approve');w.go('Next');}
  assert.equal(w.state(),'install');assert.equal(w.link().href,release.url);
  const resumed=await wizard(w.storage,undefined,{platform:'windows'});
  assert.equal(resumed.state(),'install');resumed.go('Back');
  assert.equal(resumed.state(),skipped?'download':'approve');
 }
});
test('Windows manual refresh is a failure-only recovery path and persists across reload',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const w=await wizard(new Map(),undefined,{platform:'windows'});
 w.go('Skip this step');assert.equal(w.state(),'install');w.install();
 for(let i=0;i<20;i++){await new Promise(r=>setImmediate(r));t.mock.timers.tick(1000);}
 await new Promise(r=>setImmediate(r));assert.equal(w.state(),'error');
 w.go('Try again');assert.equal(w.state(),'policy');assert.equal(w.link().href,undefined);
 w.go('Policies are ready');assert.equal(w.state(),'install');
 const resumed=await wizard(w.storage,undefined,{platform:'windows'});
 resumed.go('Back');assert.equal(resumed.state(),'policy');resumed.go('Back');assert.equal(resumed.state(),'download');
});

test('macOS restart checkpoint resumes in a new browser session without authorizing installation automatically',async()=>{
 const durable=new Map();
 const w=await wizard(new Map(),undefined,{localStorage:durable});
 await w.download();w.go('Next');
 assert.equal(w.state(),'policy');
 assert.equal(w.restartLabel(),'Continue after restart');
 assert.equal(w.link().href,undefined);
 const fresh=await wizard(new Map(),undefined,{localStorage:durable});
 assert.equal(fresh.state(),'policy');
 assert.equal(fresh.link().href,undefined);
 fresh.go('Back');assert.equal(fresh.state(),'approve');
 assert.equal(durable.size,0);
 fresh.go('Next');
 const restarted=await wizard(new Map(),undefined,{localStorage:durable});
 restarted.go('Policies are ready');assert.equal(restarted.state(),'install');
 assert.equal(restarted.link().href,release.url);
 assert.equal(durable.size,0);
 const win=await wizard(new Map(),undefined,{platform:'windows',localStorage:durable});
 win.go('Skip this step');assert.equal(win.state(),'install');
 assert.equal(durable.size,0);
});
test('expired or mismatched restart checkpoint cannot resume a different release',async()=>{
 for(const patch of [{savedAt:0},{version:'0.0.1'},{platform:'windows'},{id:'c'.repeat(32)}]){
  const durable=new Map();
  const w=await wizard(new Map(),undefined,{localStorage:durable});
  w.go('Skip this step');
  assert.equal(durable.size,1);
  const [key,value]=[...durable][0];
  durable.set(key,JSON.stringify({...JSON.parse(value),...patch}));
  const fresh=await wizard(new Map(),undefined,{localStorage:durable});
  assert.equal(fresh.state(),'download');
  assert.equal(durable.size,0);
 }
});
test('policy page has a single installation action and no downloadable refresh command',()=>{
 const policy=html.split('data-crx-step="policy"')[1].split('data-crx-step="install"')[0];
 assert.equal([...policy.matchAll(/data-crx-go="install"/g)].length,1);
 assert.match(policy,/Command|⌘Q/);
 assert.doesNotMatch(policy,/orna-refresh-policy|Download refresh command|Automatic refresh/i);
});

test('macOS restart view follows approved text-only layout',()=>{
 const policy=html.split('data-crx-step="policy"')[1].split('data-crx-step="install"')[0];
 assert.match(policy,/<p class="crx-macos-only"(?: id="crx-mac-restart")?>Press Command \+ Q \(⌘Q\) to quit Microsoft Edge completely, then reopen the browser to apply the authorization\.<\/p>/);
 assert.doesNotMatch(policy,/crx-restart-browser|crx-restart-fallback|microsoft-edge:|Return to this page after restarting Edge|Your installation progress is saved/);
 assert.match(policy,/id="crx-policy-continue" class="primary crx-primary" data-crx-go="install"/);
});

test('new install requires sign-in or activation, but an installed extension stays openable',async()=>{
 for(const [status,body,dest] of [[401,{error:'sign_in_required'},'/account/?product=orna&view=install'],[403,{error:'orna_activation_required',schema_version:1},'/products/orna/activate/']]){
  const fetchRelease=()=>Response.json(body,{status});
  const w=await wizard(new Map(),undefined,{fetchRelease});
  assert.deepEqual(w.navigations,[dest]);assert.equal(w.link().href,undefined);
  const installed=await wizard(new Map(),{sendMessage(_id,_msg,cb){cb({ready:true,id:release.id,browser:'edge',channel:'crx',version:release.version});}},{fetchRelease});
  assert.equal(installed.state(),'done');assert.deepEqual(installed.navigations,[]);
 }
});
test('first-party initial download link is fixed, never an arbitrary redirect',async()=>{
 const metadata={...release,install_url:'/products/orna/download/package.crx'};
 const w=await wizard(new Map(),undefined,{fetchRelease:()=>Response.json(metadata)});
 w.go('Skip this step');w.go('Policies are ready');assert.equal(w.link().href,metadata.install_url);
 assert.equal(await fetchCrxRelease(()=>Response.json({...metadata,install_url:'https://evil.test/package.crx'}),false),null);
});

test('Chrome requests its own metadata and rejects Edge package URLs and Windows target',async()=>{
 const pkg='/products/orna/download/chrome/package.crx';
 const chrome={...release,install_url:pkg};
 const seen=[];
 const fetcher=body=>async url=>{seen.push(url);return Response.json(body);};
 assert.deepEqual(await fetchCrxRelease(fetcher(chrome),false,{browser:'chrome'}),chrome);
 assert.equal(seen.at(-1),'/api/products/orna/install/crx/chrome');
 assert.equal(await fetchCrxRelease(fetcher({...chrome,install_url:'/products/orna/download/package.crx'}),false,{browser:'chrome'}),null);
 const windows={...chrome,account:'c'.repeat(32),browser:'chrome'};
 assert.deepEqual(await fetchCrxRelease(fetcher(windows),true,{browser:'chrome'}),windows);
 assert.equal(seen.at(-1),'/api/products/orna/install/crx/chrome/windows');
 assert.equal(await fetchCrxRelease(fetcher({...windows,browser:'edge'}),true,{browser:'chrome'}),null);
 let denied;
 assert.equal(await fetchCrxRelease(async()=>Response.json({error:'orna_activation_required',schema_version:1},{status:403}),true,{browser:'chrome',onDenied:value=>denied=value}),null);
 assert.equal(denied,'/products/orna/activate/');
});

test('Chrome wizard authorizes the selected platform and links only to the Chrome package',async()=>{
 for(const platform of ['macos','windows']){
  const w=await wizard(new Map(),undefined,{platform,browser:'chrome'});
  assert.equal(w.state(),'download');
  await w.download();assert.equal(w.state(),'approve');
  w.go('Next');
  if(platform==='macos'){assert.equal(w.state(),'policy');w.go('Policies are ready');}
  assert.equal(w.state(),'install');
  assert.equal(w.link().href,'/products/orna/download/chrome/package.crx');
 }
});
