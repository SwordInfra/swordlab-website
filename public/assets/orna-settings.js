import {initializeAuthenticatedRetain} from './orna-retain.js';
import {setCopy} from './site-copy.mjs';
const $=id=>document.getElementById(id);
const form=$('sync-form'), options=$('sync-options'), storage=$('pdf-storage-options'), retry=$('sync-retry'), message=$('sync-message');
const dialog=$('sync-confirm');
let current=null,loading=false,saving=false,uncertain=false,version=null,acceptedMode=null,pendingMode=null,disableVersion=null,stale=false;
const path='/api/products/orna/settings';
let availableModes=new Set();
const validMode=mode=>['off','orna_cloud'].includes(mode);
function signIn(){location.replace('/account/?product=orna');}
let messageTimer=null;
function say(text,tone='info'){
  if(messageTimer!==null){clearTimeout(messageTimer);messageTimer=null;}
  setCopy(message,text);message.hidden=!text;message.dataset.tone=tone;
  if(text&&tone==='success'){
    messageTimer=setTimeout(()=>{messageTimer=null;say('');},3000);
  }
}
const preferences=value=>({sync_mode:value.sync_mode,sync_local_pdfs:value.sync_local_pdfs,store_online_pdfs:value.store_online_pdfs,online_pdf_preference:value.online_pdf_preference||'source'});
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function selection(){return preferences({sync_mode:form.elements.sync_mode.value,sync_local_pdfs:form.elements.sync_local_pdfs.checked,store_online_pdfs:form.elements.store_online_pdfs.checked,online_pdf_preference:form.elements.online_pdf_preference.value});}
function refresh(){
  const off=selection().sync_mode==='off';
  options.disabled=loading||saving||uncertain||!current;storage.disabled=loading||stale||!current||off;
  $('online-pdf-preference').hidden=off||!selection().store_online_pdfs;
  setCopy($('pdf-privacy'),off?'Enable cloud sync to use PDF storage.':'Saved source URLs, including local PDF paths, are private catalog metadata. PDF files are uploaded only with your consent.');
}
async function request(body){
  const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401){signIn();return null;}
  if(!response.ok){const error=Error('Settings unavailable');error.status=response.status;throw error;}
  const value=await response.json();
  if(!['source','cloud',undefined].includes(value.online_pdf_preference)||!validMode(value.sync_mode)||typeof value.sync_local_pdfs!=='boolean'||typeof value.store_online_pdfs!=='boolean')throw Error('Unsupported settings');
  return value;
}
function render(value){
  current=preferences(value);version=value.updated_at;acceptedMode=current.sync_mode;disableVersion=null;
  availableModes=new Set(value.providers?.filter(p=>p.available).map(p=>p.mode)||[]);
  for(const input of form.querySelectorAll('input[type=radio]')){
    input.checked=input.value===current.sync_mode;
    input.disabled=!validMode(input.value)||!availableModes.has(input.value);
  }
  form.elements.sync_local_pdfs.checked=current.sync_local_pdfs;
  form.elements.store_online_pdfs.checked=current.store_online_pdfs;
  form.elements.online_pdf_preference.value=current.online_pdf_preference;
  $('sync-panel').hidden=false;
}
async function load(){
  if(loading||saving)return;loading=true;refresh();retry.hidden=true;say('Loading settings…');
  try{const value=await request();if(value){render(value);uncertain=false;stale=false;say('');void initializeAuthenticatedRetain();}}
  catch{current=null;say('Unable to load settings. Please try again.','error');retry.hidden=false;}
  finally{loading=false;refresh();}
}
async function autosave(){
  if(loading||saving||stale||!current||!validMode(selection().sync_mode)||!availableModes.has(selection().sync_mode))return;
  if(!uncertain&&equal(current,selection()))return;
  saving=true;refresh();retry.hidden=true;say('Saving…');
  try{
    // Serialize writes; changes made during a request are captured in the next snapshot.
    // Never render a stale response over newer local selections.
    while(uncertain||!equal(current,selection())){
      const selected=selection();
      const body=selected.sync_mode==='off'?{...selected,confirm_disable:true,expected_updated_at:disableVersion}:{...selected,expected_updated_at:version};
      const value=await request(body);
      if(!value)return;
      const confirmed=preferences(value);
      if(!equal(confirmed,selected))throw Error('Settings not confirmed');
      current=confirmed;version=value.updated_at;uncertain=false;
    }
    say('Changes saved.','success');
  }catch(error){
    // A lost response may have committed. Retry the latest full snapshot even
    // if it matches the last confirmed state.
    uncertain=true;stale=error.status===409||error.status===403;say(stale?'Settings changed. Reload and confirm the change again.':'Unable to save settings. Please retry.','error');retry.hidden=false;
  }finally{saving=false;refresh();}
}
function setMode(mode){for(const input of form.querySelectorAll('input[type=radio]'))input.checked=input.value===mode;}
function cancelConfirmation(){pendingMode=null;dialog.close();refresh();}
function confirmMode(mode){
  pendingMode=mode;
  const disabling=mode==='off';
  setCopy($('sync-confirm-title'),disabling?'Disable Cloud Sync?':'Enable Orna Cloud?');
  setCopy($('sync-confirm-copy'),disabling?'Cloud synchronization will stop across all your devices.':'Your reading progress and authorized library data will be synchronized with Orna Cloud across your devices.');
  setCopy($('sync-confirm-warning'),disabling?'Your cloud and local data will be retained. You can turn Cloud Sync back on to resume synchronization.':'Your local records will be preserved.');
  const extra=$('sync-confirm-extra'),flags=selection();
  extra.hidden=disabling||!flags.sync_local_pdfs&&!flags.store_online_pdfs;
  setCopy(extra,'Your previously enabled PDF storage preferences will also apply when supported.');
  setCopy($('sync-confirm-action'),disabling?'Disable Cloud Sync':'Enable Orna Cloud');
  dialog.showModal();
  $('sync-confirm-cancel').focus();
}
$('sync-confirm-cancel').onclick=cancelConfirmation;
dialog.oncancel=event=>{event.preventDefault();cancelConfirmation();};
$('sync-confirm-action').onclick=()=>{
  if(!pendingMode||!availableModes.has(pendingMode)){cancelConfirmation();return;}
  acceptedMode=pendingMode;pendingMode=null;
  if(acceptedMode==='off')disableVersion=version;
  setMode(acceptedMode);dialog.close();refresh();void autosave();
};
form.onchange=()=>{
  const mode=selection().sync_mode;
  if(mode!==acceptedMode){
    setMode(acceptedMode);refresh();
    if(!loading&&!saving&&!uncertain&&validMode(mode)&&availableModes.has(mode))confirmMode(mode);
    return;
  }
  refresh();void autosave();
};
form.onsubmit=event=>event.preventDefault();
retry.onclick=()=>current&&!stale?autosave():load();
await load();
