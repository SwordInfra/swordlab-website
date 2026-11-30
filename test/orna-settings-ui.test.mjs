import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=path=>readFile(new URL('../public/'+path,import.meta.url),'utf8');
const base={sync_mode:'off',sync_local_pdfs:false,store_online_pdfs:false};
const providers=['off','orna_cloud','google_drive','evernote'].map(mode=>({mode,available:['off','orna_cloud'].includes(mode)}));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function setup(){
  const radios=providers.map(({mode})=>({value:mode,checked:false}));
  const mode={get value(){return radios.find(r=>r.checked)?.value||'';}};
  const local={checked:false},online={checked:false};
  const form={elements:{sync_mode:mode,sync_local_pdfs:local,store_online_pdfs:online},querySelectorAll:()=>radios};
  const nodes=Object.fromEntries(['sync-options','pdf-storage-options','sync-save','sync-retry','sync-message','pdf-privacy','sync-panel'].map(id=>[id,{dataset:{}}]));
  nodes['sync-form']=form;
  const posts=[];
  let stored={...base};
  const fetch=async(path,options)=>{
    if(options.method==='GET')return Response.json({...stored,providers});
    return new Promise(resolve=>posts.push({data:JSON.parse(options.body),complete(ok=true){if(ok)stored={...this.data};resolve(ok?Response.json({...stored,providers}):new Response(null,{status:503}));}}));
  };
  const run=new Function('document','fetch','location','return (async()=>{'+await read('assets/orna-settings.js')+'})()');
  await run({getElementById:id=>nodes[id]},fetch,{replace(){throw Error('unexpected redirect');}});
  const change=()=>form.onchange();
  return {nodes,posts,local,online,change,select(value){for(const r of radios)r.checked=r.value===value;change();}};
}
test('Orna settings contain no manual save, compatibility disclaimer or redundant navigation label',async()=>{
  const html=await read('console/orna/index.html');
  assert.doesNotMatch(html,/Save changes|PDF file uploads require a compatible Orna extension|settings-nav-label/);
});
test('settings autosave serializes rapid edits and retries failed writes without losing selection',async()=>{
  const ui=await setup();
  assert.equal(ui.nodes['pdf-storage-options'].disabled,true);
  ui.select('orna_cloud');
  assert.equal(ui.posts.length,1);
  assert.equal(ui.nodes['pdf-storage-options'].disabled,false);
  ui.local.checked=true;ui.change();
  ui.online.checked=true;ui.change();
  assert.equal(ui.posts.length,1);
  ui.posts[0].complete();await tick();
  assert.equal(ui.posts.length,2);
  assert.deepEqual(ui.posts[1].data,{sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:true});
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
  assert.equal(ui.nodes['pdf-storage-options'].disabled,true);
  assert.deepEqual(ui.posts[4].data,{sync_mode:'off',sync_local_pdfs:true,store_online_pdfs:false});
  ui.posts[4].complete();await tick();
  assert.equal(ui.posts.length,5);
});
