import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setCopy} from '../public/assets/site-copy.mjs';
const read=path=>readFile(new URL('../public/'+path,import.meta.url),'utf8');
const base={sync_mode:'off',sync_local_pdfs:false,store_online_pdfs:false,online_pdf_preference:'source'};
const providers=['off','orna_cloud'].map(mode=>({mode,available:['off','orna_cloud'].includes(mode)}));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function setup({capabilities,usage,usageStatus=200,beforeSettings,pdfProviders}={}){
  const radios=providers.map(({mode})=>({value:mode,checked:false}));
  const mode={get value(){return radios.find(r=>r.checked)?.value||'';}};
  const local={checked:false},online={checked:false},preference={value:'source'},pdfProvider={value:'orna_cloud',options:['orna_cloud','google_drive','dropbox'].map(value=>({value}))};
  const form={elements:{sync_mode:mode,sync_local_pdfs:local,store_online_pdfs:online,online_pdf_preference:preference,pdf_storage_provider:pdfProvider},querySelectorAll:()=>radios};
  const nodes=Object.fromEntries(['pdf-provider-authorization','online-pdf-preference','sync-options','pdf-storage-options','sync-save','sync-retry','sync-message','pdf-privacy','sync-panel','sync-confirm','sync-confirm-title','sync-confirm-copy','sync-confirm-warning','sync-confirm-extra','sync-confirm-action','sync-confirm-cancel','local-pdf-entitlement','online-pdf-entitlement','cloud-entitlement','cloud-usage','cloud-plan','cloud-usage-message','cloud-usage-metrics','cloud-retained','cloud-retained-note','cloud-storage','cloud-storage-value','cloud-storage-note','cloud-records','cloud-records-value','cloud-records-note'].map(id=>[id,{dataset:{},classList:{classes:new Set(),toggle(name,on){if(on)this.classes.add(name);else this.classes.delete(name);},contains(name){return this.classes.has(name);}},setAttribute(name,value){this[name]=String(value);},removeAttribute(name){delete this[name];}}]));
  nodes['sync-form']=form;
  const storageCard={hidden:false};
  nodes['pdf-storage-options'].closest=selector=>{assert.equal(selector,'.settings-card');return storageCard;};
  const dialog=nodes['sync-confirm'];
  dialog.showModal=()=>{dialog.open=true;};dialog.close=()=>{dialog.open=false;};
  nodes['sync-confirm-cancel'].focus=()=>{};
  const posts=[],reads=[];
  let retainCalls=0;
  let stored={...base,updated_at:null};
  const fetch=async(path,options)=>{
    if(path.endsWith('/cloud-usage')){
      reads.push(path);assert.equal(options.method??'GET','GET');
      return Response.json(usage??{},{status:usageStatus});
    }
    assert.equal(path,'/api/products/orna/settings');
    const offered=providers.map(p=>({...p,available:p.available&&(p.mode==='off'||capabilities?.cloud_sync!==false)}));
    if(options.method==='GET'){await beforeSettings?.(reads);return Response.json({...stored,providers:offered,...(pdfProviders?{pdf_storage_providers:pdfProviders}:{}),...(capabilities?{capabilities}:{})});}
    return new Promise(resolve=>posts.push({data:JSON.parse(options.body),complete(ok=true,code){if(ok)stored={...stored,...this.data,updated_at:(stored.updated_at??0)+1};resolve(ok?Response.json({...stored,providers:offered,...(pdfProviders?{pdf_storage_providers:pdfProviders}:{}),...(capabilities?{capabilities}:{})}):code?Response.json({error:code},{status:409}):new Response(null,{status:503}));}}));
  };
  const timers=new Map();let nextTimer=0;
  const setTimer=(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,ms});return id;};
  const clearTimer=id=>timers.delete(id);
  const source=(await read('assets/orna-settings.js'))
    .replace(/^import \{initializeAuthenticatedRetain\} from '\.\/orna-retain\.js';\n/m,'')
    .replace(/^import \{setCopy\} from '\.\/site-copy\.mjs';\n/m,'');
  const run=new Function('document','fetch','location','setTimeout','clearTimeout','setCopy','initializeAuthenticatedRetain','return (async()=>{'+source+'})()');
  await run({getElementById:id=>nodes[id],documentElement:{lang:'en'}},fetch,{replace(){throw Error('unexpected redirect');}},setTimer,clearTimer,setCopy,()=>{retainCalls++;return Promise.resolve();});
  assert.equal(retainCalls,1,'Retain initializes after authenticated settings load');
  const change=()=>form.onchange();
  return {nodes,posts,reads,storageCard,local,online,preference,pdfProvider,change,timers,select(value){for(const r of radios)r.checked=r.value===value;change();}};
}
test('Orna settings contain no manual save, compatibility disclaimer or redundant navigation label',async()=>{
  const html=await read('console/orna/index.html');
  assert.doesNotMatch(html,/Save changes|PDF file uploads require a compatible Orna extension|settings-nav-label/);
});
test('settings autosave serializes rapid edits and retries failed writes without losing selection',async()=>{
  const ui=await setup();
  assert.equal(ui.nodes['pdf-storage-options'].disabled,true);
  ui.select('orna_cloud');
  assert.equal(ui.posts.length,0);
  assert.equal(ui.nodes['sync-confirm'].open,true);
  ui.nodes['sync-confirm-cancel'].onclick();
  assert.equal(ui.posts.length,0);
  ui.select('orna_cloud');
  ui.nodes['sync-confirm-action'].onclick();
  assert.equal(ui.posts.length,1);
  assert.equal(ui.nodes['pdf-storage-options'].disabled,false);
  ui.local.checked=true;ui.change();
  ui.online.checked=true;ui.change();
  assert.equal(ui.posts.length,1);
  ui.posts[0].complete();await tick();
  assert.equal(ui.posts.length,2);
  assert.deepEqual(ui.posts[1].data,{sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:true,online_pdf_preference:'source',expected_updated_at:1});
  ui.posts[1].complete();await tick();
  assert.equal(ui.nodes['sync-message'].textContent,'Changes saved.');
  ui.online.checked=false;ui.change();
  ui.posts[2].complete(false);await tick();
  assert.equal(ui.nodes['sync-message'].dataset.tone,'error');
  assert.equal(ui.online.checked,false);
  assert.equal(ui.nodes['sync-retry'].hidden,false);
  ui.nodes['sync-retry'].onclick();
  assert.equal(ui.posts.length,4);
  assert.equal(ui.posts[3].data.store_online_pdfs,false);
  ui.posts[3].complete();await tick();
  assert.equal(ui.nodes['sync-message'].textContent,'Changes saved.');
  ui.select('off');
  assert.equal(ui.posts.length,4);
  assert.match(ui.nodes['sync-confirm-warning'].textContent,/cloud and local data will be retained/i);
  ui.nodes['sync-confirm-cancel'].onclick();
  assert.equal(ui.posts.length,4);
  ui.select('off');
  ui.nodes['sync-confirm-action'].onclick();
  assert.equal(ui.nodes['pdf-storage-options'].disabled,true);
  assert.deepEqual(ui.posts[4].data,{sync_mode:'off',sync_local_pdfs:true,store_online_pdfs:false,online_pdf_preference:'source',confirm_disable:true,expected_updated_at:3});
  ui.posts[4].complete();await tick();
  assert.equal(ui.posts.length,5);
});

test('successful saves dismiss after three seconds without hiding later errors or saving messages',async()=>{
  const ui=await setup(),message=ui.nodes['sync-message'];
  ui.select('orna_cloud');ui.nodes['sync-confirm-action'].onclick();
  assert.equal(message.textContent,'Saving…');
  assert.equal(ui.timers.size,0);
  ui.posts[0].complete();await tick();
  assert.equal(message.textContent,'Changes saved.');
  assert.equal(message.hidden,false);
  assert.equal(ui.timers.size,1);
  const first=[...ui.timers.values()][0];
  assert.equal(first.ms,3000);
  ui.local.checked=true;ui.change();
  assert.equal(ui.timers.size,0);
  assert.equal(message.textContent,'Saving…');
  ui.posts[1].complete(false);await tick();
  assert.equal(message.dataset.tone,'error');
  assert.equal(ui.timers.size,0);
  ui.nodes['sync-retry'].onclick();
  ui.posts[2].complete();await tick();
  const [id,timer]=[...ui.timers.entries()][0];
  assert.equal(timer.ms,3000);
  ui.timers.delete(id);timer.fn();
  assert.equal(message.hidden,true);
  assert.equal(message.textContent,'');
});

test('online PDF preference is hidden while disabled and autosaves source or cloud',async()=>{
  const ui=await setup();
  assert.equal(ui.nodes['online-pdf-preference'].hidden,true);
  ui.select('orna_cloud');ui.nodes['sync-confirm-action'].onclick();
  ui.posts[0].complete();await tick();
  ui.online.checked=true;ui.change();
  assert.equal(ui.nodes['online-pdf-preference'].hidden,false);
  ui.posts[1].complete();await tick();
  ui.preference.value='cloud';ui.change();
  assert.equal(ui.posts[2].data.online_pdf_preference,'cloud');
  ui.posts[2].complete();await tick();
  ui.online.checked=false;ui.change();
  assert.equal(ui.nodes['online-pdf-preference'].hidden,true);
});

test('Plus retains the Pro badge even when cloud usage fails; settings remain usable',async()=>{
  const ui=await setup({capabilities:{cloud_sync:true,local_pdf_storage:false},usageStatus:503});
  await tick();
  assert.equal(ui.reads.length,1);
  assert.equal(ui.nodes['local-pdf-entitlement'].hidden,false);
  assert.notEqual(ui.local.hidden,true);
  assert.equal(ui.nodes['online-pdf-entitlement'].hidden,true);
  assert.equal(ui.online.disabled,false);
  assert.equal(ui.local.disabled,true);
  assert.equal(ui.nodes['cloud-entitlement'].hidden,true);
  assert.equal(ui.storageCard.hidden,false);
  assert.equal(ui.nodes['cloud-usage-message'].textContent,'Cloud usage is temporarily unavailable.');
  ui.select('orna_cloud');ui.nodes['sync-confirm-action'].onclick();
  assert.equal(ui.posts.length,1);
  assert.equal(ui.posts[0].data.sync_local_pdfs,false);
  ui.posts[0].complete();await tick();
  assert.equal(ui.nodes['sync-message'].textContent,'Changes saved.');
});

test('Free shows retained values and unavailable meters, and keeps both locked PDF controls visible',async()=>{
  const capabilities={cloud_sync:false,local_pdf_storage:false};
  const ui=await setup({capabilities,usage:{effective_plan:'free',capabilities,limits:{storage_bytes:0,synced_records:0},storage_bytes:220000000,synced_records:8,retention:{state:'retained',deadline:Date.UTC(2027,1,4)}}});
  await tick();
  assert.equal(ui.nodes['cloud-plan'].dataset.plan,'free');
  assert.equal(ui.nodes['cloud-entitlement'].hidden,false);
  assert.notEqual(ui.storageCard.hidden,true);
  assert.equal(ui.nodes['pdf-storage-options'].disabled,true);
  assert.equal(ui.nodes['local-pdf-entitlement'].hidden,false);
  assert.equal(ui.nodes['online-pdf-entitlement'].hidden,false);
  for(const input of [ui.local,ui.online]){
    assert.notEqual(input.hidden,true);
    assert.equal(input.disabled,true);
  }
  assert.equal(ui.nodes['cloud-usage-metrics'].hidden,false);
  for(const id of ['storage','records']){
    const bar=ui.nodes['cloud-'+id];
    assert.equal(bar.hidden,false);
    assert.equal(bar.value,0);
    assert.equal(bar.max,1);
    assert.equal(bar.classList.contains('quota-unavailable'),true);
    assert.equal(bar['aria-hidden'],'true');
    assert.equal(ui.nodes['cloud-'+id+'-note'].textContent,'Not included');
  }
  assert.equal(ui.nodes['cloud-retained'].hidden,false);
  assert.equal(ui.nodes['cloud-storage-value'].textContent,'0.22 GB');
  assert.equal(ui.nodes['cloud-records-value'].textContent,'8');
  assert.match(ui.nodes['cloud-retained-note'].textContent,/Your cloud data is retained/);
  ui.select('orna_cloud');
  assert.equal(ui.posts.length,0);
});

test('Pro displays unlimited synchronized records without a quota bar',async()=>{
  const capabilities={cloud_sync:true,local_pdf_storage:true};
  const ui=await setup({capabilities,usage:{effective_plan:'pro',capabilities,limits:{storage_bytes:100e9,synced_records:null},storage_bytes:2e9,synced_records:2486,retention:{state:'eligible'}}});
  await tick();
  assert.equal(ui.nodes['cloud-plan'].dataset.plan,'pro');
  assert.equal(ui.nodes['cloud-usage-metrics'].hidden,false);
  assert.equal(ui.nodes['cloud-records'].hidden,true);
  assert.equal(ui.nodes['cloud-records-value'].textContent,'2,486');
  assert.equal(ui.nodes['local-pdf-entitlement'].hidden,true);
  assert.notEqual(ui.local.hidden,true);
  assert.notEqual(ui.online.hidden,true);
  assert.equal(ui.local.disabled,false);
  assert.equal(ui.online.disabled,false);
  assert.equal(ui.nodes['online-pdf-entitlement'].hidden,true);
});

test('Free without retained data still shows both unavailable meters and no fake quota',async()=>{
  const capabilities={cloud_sync:false,local_pdf_storage:false,online_pdf_storage:false};
  const ui=await setup({capabilities,usage:{effective_plan:'free',capabilities,limits:{storage_bytes:0,synced_records:0},storage_bytes:0,synced_records:0,retention:{state:'unentitled'}}});
  await tick();
  assert.equal(ui.nodes['cloud-usage-metrics'].hidden,false);
  assert.equal(ui.nodes['cloud-retained'].hidden,true);
  assert.equal(ui.nodes['cloud-storage-value'].textContent,'0 GB');
  assert.equal(ui.nodes['cloud-records-value'].textContent,'0');
  assert.equal(ui.nodes['cloud-storage'].value,0);
  assert.equal(ui.nodes['cloud-records'].value,0);
});

test('cloud usage request starts before settings response, without waiting for settings',async()=>{
  const capabilities={cloud_sync:true,local_pdf_storage:true};
  let startedBeforeSettings=false;
  await setup({capabilities,usageStatus:503,beforeSettings:async reads=>{
    await tick();startedBeforeSettings=reads.length===1;
  }});
  assert.equal(startedBeforeSettings,true);
});

test('reading synchronization offers only current supported modes',async()=>{
  const html=await read('console/orna/index.html');
  assert.deepEqual([...html.matchAll(/name="sync_mode" value="([^"]+)"/g)].map(match=>match[1]),['off','orna_cloud']);
  assert.doesNotMatch(html,/evernote/i);
});

test('provider selection preserves previous value and prompts for authorization after rejection',async()=>{
  const ui=await setup({pdfProviders:[{provider:'orna_cloud',available:true},{provider:'google_drive',available:true},{provider:'dropbox',available:false}]});
  ui.select('orna_cloud');ui.nodes['sync-confirm-action'].onclick();ui.posts[0].complete();await tick();
  ui.pdfProvider.value='dropbox';ui.change();assert.equal(ui.pdfProvider.value,'orna_cloud');assert.equal(ui.posts.length,1);
  ui.pdfProvider.value='google_drive';ui.change();assert.equal(ui.posts[1].data.pdf_storage_provider,'google_drive');
  ui.posts[1].complete(false,'pdf_provider_authorization_required');await tick();
  assert.equal(ui.pdfProvider.value,'orna_cloud');assert.equal(ui.nodes['pdf-provider-authorization'].hidden,false);
  assert.equal(ui.nodes['sync-message'].textContent,'');
  ui.pdfProvider.value='google_drive';ui.change();ui.posts[2].complete();await tick();
  assert.equal(ui.pdfProvider.value,'google_drive');assert.equal(ui.nodes['pdf-provider-authorization'].hidden,true);
});

test('Off and its confirmation distinguish library sync from automatic Reading Activity',async()=>{
  const ui=await setup();
  ui.select('orna_cloud');
  ui.nodes['sync-confirm-action'].onclick();
  ui.posts[0].complete();await tick();
  ui.select('off');
  assert.equal(ui.nodes['sync-confirm'].open,true);
  assert.equal(ui.posts.length,1);
  const page=await read('console/orna/index.html');
  const off=page.match(/value="off"[^]*?<small>([^<]+)<\/small>/)[1];
  const confirm=ui.nodes['sync-confirm-copy'].textContent;
  const {runInNewContext}=await import('node:vm');
  const context={};runInNewContext(await read('assets/site-i18n-catalog.js'),context);
  for(const text of [off,confirm]){
    assert.match(text,/Reading Activity continues to sync while signed in/);
    assert.match(text,/library/i);
    for(const [locale,pattern] of [['zh-CN',/阅读足迹.*同步/],['zh-TW',/閱讀足跡.*同步/],['ja',/読書の記録.*同期/]]){
      assert.match(context.SwordLabTranslations[locale][text],pattern,locale);
    }
  }
});
