const $=id=>document.getElementById(id);
const form=$('sync-form'), options=$('sync-options'), storage=$('pdf-storage-options'), retry=$('sync-retry'), message=$('sync-message');
let current=null,loading=false,saving=false,uncertain=false;
const path='/api/products/orna/settings';
const validMode=mode=>['off','orna_cloud'].includes(mode);
function signIn(){location.replace('/account/?product=orna');}
function say(text,tone='info'){message.textContent=text;message.hidden=!text;message.dataset.tone=tone;}
const preferences=value=>({sync_mode:value.sync_mode,sync_local_pdfs:value.sync_local_pdfs,store_online_pdfs:value.store_online_pdfs});
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function selection(){return preferences({sync_mode:form.elements.sync_mode.value,sync_local_pdfs:form.elements.sync_local_pdfs.checked,store_online_pdfs:form.elements.store_online_pdfs.checked});}
function refresh(){
  const off=selection().sync_mode==='off';
  options.disabled=loading||!current;storage.disabled=loading||!current||off;
  $('pdf-privacy').textContent=off?'Enable cloud sync to use PDF storage.':'Your files are private and uploaded only with your consent.';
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
  current=preferences(value);
  for(const input of form.querySelectorAll('input[type=radio]')){
    input.checked=input.value===current.sync_mode;
    input.disabled=!validMode(input.value)||!value.providers?.some(p=>p.mode===input.value&&p.available);
  }
  form.elements.sync_local_pdfs.checked=current.sync_local_pdfs;
  form.elements.store_online_pdfs.checked=current.store_online_pdfs;
  $('sync-panel').hidden=false;
}
async function load(){
  if(loading||saving)return;loading=true;refresh();retry.hidden=true;say('Loading settings…');
  try{const value=await request();if(value){render(value);uncertain=false;say('');}}
  catch{current=null;say('Unable to load settings. Please try again.','error');retry.hidden=false;}
  finally{loading=false;refresh();}
}
async function autosave(){
  if(loading||saving||!current||!validMode(selection().sync_mode))return;
  if(!uncertain&&equal(current,selection()))return;
  saving=true;retry.hidden=true;say('Saving…');
  try{
    // Serialize writes; changes made during a request are captured in the next snapshot.
    // Never render a stale response over newer local selections.
    while(uncertain||!equal(current,selection())){
      const selected=selection();
      const value=await request(selected);
      if(!value)return;
      const confirmed=preferences(value);
      if(!equal(confirmed,selected))throw Error('Settings not confirmed');
      current=confirmed;uncertain=false;
    }
    say('Changes saved.','success');
  }catch{
    // A lost response may have committed. Retry the latest full snapshot even
    // if it matches the last confirmed state.
    uncertain=true;say('Unable to save settings. Please retry.','error');retry.hidden=false;
  }finally{saving=false;refresh();}
}
form.onchange=()=>{refresh();void autosave();};
form.onsubmit=event=>event.preventDefault();
retry.onclick=()=>current?autosave():load();
await load();
