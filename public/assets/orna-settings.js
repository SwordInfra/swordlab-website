const $=id=>document.getElementById(id);
const form=$('sync-form'), options=$('sync-options'), storage=$('pdf-storage-options'), save=$('sync-save'), retry=$('sync-retry'), message=$('sync-message');
let current=null,busy=false;
const path='/api/products/orna/settings';
const validMode=mode=>['off','orna_cloud'].includes(mode);
function signIn(){location.replace('/account/?product=orna');}
function say(text,tone='info'){message.textContent=text;message.hidden=!text;message.dataset.tone=tone;}
function selection(){return {sync_mode:form.elements.sync_mode.value,sync_local_pdfs:form.elements.sync_local_pdfs.checked,store_online_pdfs:form.elements.store_online_pdfs.checked};}
function refresh(){
  const selected=selection(),off=selected.sync_mode==='off';
  options.disabled=busy||!current;storage.disabled=busy||!current||off;
  $('pdf-privacy').textContent=off?'Enable cloud sync to use PDF storage.':'Your files are private and uploaded only with your consent.';
  save.disabled=busy||!current||!validMode(selected.sync_mode)||JSON.stringify(selected)===JSON.stringify(current);
}
async function request(body){
  const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401){signIn();return null;}
  if(!response.ok)throw Error('Settings unavailable');
  const value=await response.json();
  if(!validMode(value.sync_mode)||typeof value.sync_local_pdfs!=='boolean'||typeof value.store_online_pdfs!=='boolean')throw Error('Unsupported settings');
  return value;
}
function render(value){
  current={sync_mode:value.sync_mode,sync_local_pdfs:value.sync_local_pdfs,store_online_pdfs:value.store_online_pdfs};
  for(const input of form.querySelectorAll('input[type=radio]')){
    input.checked=input.value===current.sync_mode;
    input.disabled=!validMode(input.value)||!value.providers?.some(p=>p.mode===input.value&&p.available);
  }
  form.elements.sync_local_pdfs.checked=current.sync_local_pdfs;
  form.elements.store_online_pdfs.checked=current.store_online_pdfs;
  $('sync-panel').hidden=false;
}
async function load(){
  if(busy)return;busy=true;refresh();retry.hidden=true;say('Loading settings…');
  try{const value=await request();if(value){render(value);say('');}}
  catch{current=null;say('Unable to load settings. Please try again.','error');retry.hidden=false;}
  finally{busy=false;refresh();}
}
form.onchange=()=>{say('');refresh();};
form.onsubmit=async event=>{
  event.preventDefault();if(busy||save.disabled)return;
  const selected=selection();if(!validMode(selected.sync_mode))return;
  busy=true;refresh();say('Saving…');
  try{const value=await request(selected);if(value){render(value);say('Changes saved.','success');}}
  catch{current=null;say('Unable to save settings. Reload to confirm current settings.','error');retry.hidden=false;}
  finally{busy=false;refresh();}
};
retry.onclick=load;
await load();
