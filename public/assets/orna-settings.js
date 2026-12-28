import {initializeAuthenticatedRetain} from './orna-retain.js';
import {setCopy} from './site-copy.mjs';
const $=id=>document.getElementById(id);
const form=$('sync-form'), options=$('sync-options'), storage=$('pdf-storage-options'), retry=$('sync-retry'), message=$('sync-message');
const dialog=$('sync-confirm');
let current=null,loading=false,saving=false,uncertain=false,version=null,acceptedMode=null,pendingMode=null,disableVersion=null,stale=false;
const path='/api/products/orna/settings';
let availablePdfProviders=new Map(),availableModes=new Set(), cloudUsage=null,settingsCapabilities=null,usageGeneration=0;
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
const preferences=value=>({sync_mode:value.sync_mode,sync_local_pdfs:value.sync_local_pdfs,store_online_pdfs:value.store_online_pdfs,online_pdf_preference:value.online_pdf_preference||'source',pdf_storage_provider:value.pdf_storage_provider||'orna_cloud'});
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function selection(){return preferences({sync_mode:form.elements.sync_mode.value,sync_local_pdfs:form.elements.sync_local_pdfs.checked,store_online_pdfs:form.elements.store_online_pdfs.checked,online_pdf_preference:form.elements.online_pdf_preference.value,pdf_storage_provider:form.elements.pdf_storage_provider.value});}
function refresh(){
  const off=selection().sync_mode==='off';
  options.disabled=loading||saving||uncertain||!current;storage.disabled=loading||stale||!current||off;
  const restricted=settingsCapabilities||cloudUsage?.capabilities;
  const localLocked=restricted?.cloud_sync===false||restricted?.local_pdf_storage===false;
  const onlineLocked=restricted?.cloud_sync===false||restricted?.online_pdf_storage===false;
  $('local-pdf-entitlement').hidden=!localLocked;
  $('online-pdf-entitlement').hidden=!onlineLocked;
  form.elements.sync_local_pdfs.disabled=localLocked;
  form.elements.store_online_pdfs.disabled=onlineLocked;
  form.elements.pdf_storage_provider.disabled=loading||saving||uncertain||stale||off||!current;
  $('cloud-entitlement').hidden=restricted?.cloud_sync!==false;
  $('online-pdf-preference').hidden=off||!selection().store_online_pdfs;
  setCopy($('pdf-privacy'),off?'Enable cloud sync to use PDF storage.':'Saved source URLs, including local PDF paths, are private catalog metadata. PDF files are uploaded only with your consent.');
}
async function request(body){
  const response=await (globalThis.ornaRead??fetch)(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401){signIn();return null;}
  if(response.status===403&&(await response.clone().json().catch(()=>null))?.error==='orna_activation_required'){location.replace('/products/orna/activate/');return null;}
  if(!response.ok){const error=Error('Settings unavailable');error.status=response.status;error.code=(await response.json().catch(()=>null))?.error;throw error;}
  const value=await response.json();
  if(!['orna_cloud','google_drive','dropbox',undefined].includes(value.pdf_storage_provider)||!['source','cloud',undefined].includes(value.online_pdf_preference)||!validMode(value.sync_mode)||typeof value.sync_local_pdfs!=='boolean'||typeof value.store_online_pdfs!=='boolean')throw Error('Unsupported settings');
  return value;
}
function renderProviders(value){
  const list=value.pdf_storage_providers??[{provider:'orna_cloud',available:true}];
  availablePdfProviders=new Map(list.map(p=>[p.provider,p.available===true]));
  for(const option of form.elements.pdf_storage_provider.options){
    const available=availablePdfProviders.get(option.value)===true;
    option.disabled=!available;
    if(option.value!=='orna_cloud'){
      const name=option.value==='google_drive'?'Google Drive':'Dropbox';
      const implemented=list.find(p=>p.provider===option.value)?.implemented??available;
      setCopy(option,available?name:implemented?name+' — Pro exclusive':name+' — Coming soon');
    }
  }
}
function render(value){
  settingsCapabilities=value.capabilities??null;
  renderProviders(value);
  current=preferences(value);version=value.updated_at;acceptedMode=current.sync_mode;disableVersion=null;
  availableModes=new Set(value.providers?.filter(p=>p.available).map(p=>p.mode)||[]);
  for(const input of form.querySelectorAll('input[type=radio]')){
    input.checked=input.value===current.sync_mode;
    input.disabled=!validMode(input.value)||!availableModes.has(input.value);
  }
  form.elements.sync_local_pdfs.checked=current.sync_local_pdfs;
  form.elements.store_online_pdfs.checked=current.store_online_pdfs;
  form.elements.online_pdf_preference.value=current.online_pdf_preference;
  form.elements.pdf_storage_provider.value=current.pdf_storage_provider;
  $('pdf-provider-authorization').hidden=true;
  $('sync-panel').hidden=false;
}
const usagePath='/api/products/orna/billing/v1/cloud-usage';
const formatNumber=value=>new Intl.NumberFormat(globalThis.SwordLabI18n?.locale||document.documentElement.lang||'en',{maximumFractionDigits:2}).format(value);
function metric(id,value,limit,unit){
  const divisor=unit==='GB'?1e9:1;
  const fmt=n=>formatNumber(n/divisor);
  const bar=$('cloud-'+id),note=$('cloud-'+id+'-note'),unavailable=limit===0,full=limit!==null&&!unavailable&&value>=limit;
  const finiteQuota=limit!==null&&!unavailable;
  if(finiteQuota)setCopy($('cloud-'+id+'-value'),unit==='GB'?'{0} / {1} GB':'{0} / {1}',fmt(value),fmt(limit));
  else setCopy($('cloud-'+id+'-value'),unit==='GB'?'{0} GB':'{0}',fmt(value));
  bar.hidden=limit===null;
  // Zero allowance is not a percentage. Display an empty, unavailable track,
  // excluded from the accessibility tree; the actual amount and label remain.
  bar.classList.toggle('quota-unavailable',unavailable);
  if(unavailable){bar.max=1;bar.value=0;bar.setAttribute('aria-hidden','true');}
  else{
    bar.removeAttribute('aria-hidden');
    if(finiteQuota){bar.max=limit;bar.value=Math.min(value,limit);}
  }
  bar.classList.toggle('quota-full',full);note.classList.toggle('quota-full',full);
  if(unavailable)setCopy(note,'Not included');
  else if(limit===null)setCopy(note,'Unlimited');
  else if(full)setCopy(note,value>limit?'Above quota':'Quota reached');
  else setCopy(note,unit==='GB'?'{0} GB remaining':'{0} remaining',fmt(limit-value));
}
function renderUsage(value){
  const {effective_plan:plan,limits,capabilities,storage_bytes:bytes,synced_records:records}=value;
  if(!['free','plus','pro'].includes(plan)||!limits||!capabilities||!Number.isSafeInteger(bytes)||bytes<0||!Number.isSafeInteger(records)||records<0||
    !Number.isSafeInteger(limits.storage_bytes)||limits.storage_bytes<0||!(limits.synced_records===null||Number.isSafeInteger(limits.synced_records)&&limits.synced_records>=0))throw Error('Invalid usage');
  cloudUsage=value;refresh();
  $('cloud-plan').dataset.plan=plan;
  $('cloud-plan').textContent='Orna '+({free:'Free',plus:'Plus',pro:'Pro'}[plan]);
  $('cloud-plan').hidden=false;
  $('cloud-usage-message').hidden=plan!=='free';
  if(plan==='free')setCopy($('cloud-usage-message'),'Your plan does not include Cloud Sync.');
  $('cloud-usage-metrics').hidden=false;
  const retained=plan==='free'&&(bytes>0||records>0);
  $('cloud-retained').hidden=!retained;
  if(retained)setCopy($('cloud-retained-note'),'Your cloud data is retained. An eligible plan restores access.');
  metric('storage',bytes,limits.storage_bytes,'GB');metric('records',records,limits.synced_records,'');
}
// Start the independently authenticated read immediately; buffer the result
// until settings confirms access and capabilities. Catch early failures before
// awaiting settings so an abandoned request cannot reject unhandled.
async function fetchUsage(){
  try{
    const response=await (globalThis.ornaRead??fetch)(usagePath,{credentials:'same-origin',cache:'no-store'});
    return {status:response.status,value:response.ok?await response.json():null};
  }catch{return {status:0,value:null};}
}
async function loadUsage(pending=fetchUsage()){
  const generation=++usageGeneration;
  $('cloud-usage').hidden=false;
  if(!cloudUsage){
    $('cloud-usage-message').hidden=false;
    setCopy($('cloud-usage-message'),'Loading cloud usage…');
  }
  try{
    const {status,value}=await pending;
    if(generation!==usageGeneration)return;
    if(status===404){$('cloud-usage').hidden=true;return;}
    if(status===401){signIn();return;}
    if(status!==200)throw Error('Usage unavailable');
    renderUsage(value);
  }catch{
    if(generation!==usageGeneration)return;
    cloudUsage=null;
    $('cloud-usage').hidden=false;$('cloud-usage-message').hidden=false;
    $('cloud-usage-metrics').hidden=true;$('cloud-retained').hidden=true;$('cloud-plan').hidden=true;
    setCopy($('cloud-usage-message'),'Cloud usage is temporarily unavailable.');
    refresh();
  }
}
async function load(warm=false){
  if(loading||saving)return;loading=true;++usageGeneration;refresh();retry.hidden=true;if(!warm)say('Loading settings…');
  const settings=request();
  const usage=fetchUsage();
  try{const value=await settings;if(value){render(value);uncertain=false;stale=false;say('');void initializeAuthenticatedRetain();if(value.capabilities)void loadUsage(usage);else $('cloud-usage').hidden=true;}}
  catch{current=null;$('sync-panel').hidden=true;$('cloud-usage').hidden=true;say('Unable to load settings. Please try again.','error');retry.hidden=false;}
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
      const {pdf_storage_provider:provider,...rest}=selected;
      const providerChange=selected.sync_mode!=='off'&&provider!==current.pdf_storage_provider;
      const body=selected.sync_mode==='off'?{...rest,confirm_disable:true,expected_updated_at:disableVersion}:{...rest,...(providerChange?{pdf_storage_provider:provider}:{}),expected_updated_at:version};
      const value=await request(body);
      if(!value)return;
      const confirmed=preferences(value);
      if(!equal(confirmed,selected))throw Error('Settings not confirmed');
      current=confirmed;version=value.updated_at;settingsCapabilities=value.capabilities??settingsCapabilities;uncertain=false;
    }
    say('Changes saved.','success');if(settingsCapabilities)void loadUsage();
  }catch(error){
    // A lost response may have committed. Retry the latest full snapshot even
    // if it matches the last confirmed state.
    if(['pdf_provider_authorization_required','pdf_provider_unavailable','pdf_provider_busy','pdf_storage_not_entitled'].includes(error.code)){
      form.elements.pdf_storage_provider.value=current.pdf_storage_provider;
      $('pdf-provider-authorization').hidden=error.code!=='pdf_provider_authorization_required';
      uncertain=false;stale=false;
      retry.hidden=equal(current,selection());
      say(error.code==='pdf_provider_authorization_required'?'':error.code==='pdf_storage_not_entitled'?'Connecting storage accounts requires Orna Pro.':'PDF storage is temporarily unavailable. Please retry.','error');
      return;
    }
    uncertain=true;stale=error.status===409||error.status===403;say(stale?'Settings changed. Reload and confirm the change again.':'Unable to save settings. Please retry.','error');retry.hidden=false;
  }finally{saving=false;refresh();}
}
function setMode(mode){for(const input of form.querySelectorAll('input[type=radio]'))input.checked=input.value===mode;}
function cancelConfirmation(){pendingMode=null;dialog.close();refresh();}
function confirmMode(mode){
  pendingMode=mode;
  const disabling=mode==='off';
  setCopy($('sync-confirm-title'),disabling?'Disable Cloud Sync?':'Enable Orna Cloud?');
  setCopy($('sync-confirm-copy'),disabling?'Your library, PDF files and reading progress will stop syncing on all devices. Reading Activity continues to sync while signed in.':'Your reading progress and authorized library data will be synchronized with Orna Cloud across your devices.');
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
  const provider=selection().pdf_storage_provider;
  if(provider!==current?.pdf_storage_provider){
    $('pdf-provider-authorization').hidden=true;
    if(!availablePdfProviders.get(provider)||loading||saving||uncertain||stale||mode==='off'){
      form.elements.pdf_storage_provider.value=current?.pdf_storage_provider||'orna_cloud';
      refresh();return;
    }
  }
  refresh();void autosave();
};
form.onsubmit=event=>event.preventDefault();
retry.onclick=()=>current&&!stale?autosave():load();
const main=form.closest?.('main');
if(main)main.ornaView={
  refresh(warm){
    if(!warm&&!loading&&!saving)$('sync-panel').hidden=true;
    return load(warm);
  }
};
await load();
