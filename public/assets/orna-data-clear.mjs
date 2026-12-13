import {setCopy} from './site-copy.mjs';
const path='/api/products/orna/data/v1/clear';
const safeCount=n=>Number.isSafeInteger(n)&&n>=0;
export function remainingCount(state){
  const r=state?.remaining;
  if(!r||!['catalog','progress','uploads'].every(k=>safeCount(r[k]))||!safeCount(r.catalog+r.progress+r.uploads)||typeof state.clearing!=='boolean'||!safeCount(state.reset_version))throw Error('clear_unavailable');
  return r.catalog+r.progress+r.uploads;
}
// Only one request at a time, no server-side loop or stored progress.
export async function runClear(start,fetchBatch,onProgress,signal){
  const initial=remainingCount(start);
  if(typeof start.token!=='string'||!start.token||!start.clearing)throw Error('clear_unavailable');
  let state=start;
  onProgress(state,initial);
  while(state.clearing){
    signal?.throwIfAborted();
    const next=await fetchBatch(start.token,signal);
    signal?.throwIfAborted();
    if(next.reset_version!==start.reset_version||remainingCount(next)>remainingCount(state)||(next.clearing&&remainingCount(next)===remainingCount(state))||(!next.clearing&&remainingCount(next)!==0))throw Error('clear_unavailable');
    state=next;onProgress(state,initial);
  }
  return state;
}
const messages={clear_password_invalid:'Incorrect password. Please try again.',rate_limited:'Too many attempts. Please try again later.',clear_changed:'Cloud data changed. Reload and try again.',clear_authorization_invalid:'Clear authorization expired. Confirm your password again.'};
async function request(url,body,signal){
  const response=await fetch(url,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),signal});
  if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(response.status===404?'not_found':response.status===401?'sign_in_required':data.error||'clear_unavailable');}
  return response.json();
}
function setup(){
  const $=id=>document.getElementById(id),card=$('clear-card'),action=$('clear-action'),dialog=$('clear-verify'),form=$('clear-form'),password=$('clear-password'),submit=$('clear-submit'),download=$('data-download');
  let state=null,token=null,active=null,initial=0,failed=false;
  const say=(el,text,tone='info')=>{setCopy(el,text);el.hidden=!text;el.dataset.tone=tone;};
  const authRedirect=()=>location.replace('/account/?product=orna&view=data');
  function render(){
    if(!state)return;
    const count=remainingCount(state);
    card.hidden=false;action.disabled=!!active;download.disabled=state.clearing||!!active;
    setCopy(action,active?'Clearing…':failed?'Retry':state.clearing?'Continue clearing':'Clear');
    $('clear-progress').hidden=!state.clearing;
    if(state.clearing){
      const pct=initial?Math.max(0,Math.min(99,Math.floor((1-count/initial)*100))):0;
      $('clear-bar').value=pct;$('clear-percent').textContent=pct+'%';
      setCopy($('clear-phase'),failed||!active?'Clearing interrupted':'Clearing cloud data…');
      setCopy($('clear-count'),'{0} items remaining',count);
    }
  }
  async function refresh(){
    try{state=await request(path);initial=remainingCount(state);render();return true;}
    catch(e){if(e.message==='sign_in_required')authRedirect();else if(e.message!=='not_found'){card.hidden=false;action.disabled=false;setCopy(action,'Retry');say($('clear-message'),'Unable to clear cloud data. Please try again.','error');}return false;}
  }
  function close(){password.value='';dialog.close();action.focus();}
  function show(){say($('clear-verify-message'),'');dialog.showModal();password.focus();}
  async function execute(start,controller,baseline=remainingCount(start)){
    token=start.token;state=start;initial=baseline;failed=false;render();
    try{
      const done=await runClear(start,(token,signal)=>request(path+'/batch',{token},signal),next=>{state=next;render();},controller.signal);
      state=done;token=null;failed=false;say($('clear-message'),'Cloud data cleared. Cloud Sync is off. Remaining storage copies will be cleaned up.','success');
    }catch(e){
      if(controller.signal.aborted)return;
      if(e.message==='sign_in_required'){authRedirect();return;}
      if(['clear_authorization_invalid','clear_changed','not_found'].includes(e.message))token=null;
      failed=true;say($('clear-message'),messages[e.message]||'Unable to clear cloud data. Please try again.','error');
    }finally{if(active===controller){active=null;render();}}
  }
  action.addEventListener('click',async()=>{
    if(active)return;
    if(!state){await refresh();return;}
    if(failed&&token&&state.clearing){const controller=new AbortController();active=controller;say($('clear-message'),'');await execute({...state,token},controller,initial);return;}
    if(await refresh())show();
  });
  $('clear-cancel').addEventListener('click',()=>{if(!active)close();});
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!active)close();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(active||!state)return;
    const controller=new AbortController();active=controller;password.disabled=true;submit.disabled=true;$('clear-cancel').disabled=true;render();
    try{
      const promise=request(path,{password:password.value,confirm:true,reset_version:state.reset_version,settings_updated_at:state.settings_updated_at},controller.signal);password.value='';
      const started=await promise;
      close();say($('clear-message'),'');await execute(started,controller);
    }catch(e){if(controller.signal.aborted)return;if(e.message==='sign_in_required'){authRedirect();return;}say($('clear-verify-message'),messages[e.message]||'Unable to clear cloud data. Please try again.','error');if(e.message==='clear_changed'){await refresh();}}
    finally{if(active===controller)active=null;password.disabled=false;submit.disabled=false;$('clear-cancel').disabled=false;render();}
  });
  window.addEventListener('pagehide',()=>active?.abort());
  window.addEventListener('pageshow',event=>{if(event.persisted){active=null;token=null;failed=false;password.disabled=false;submit.disabled=false;$('clear-cancel').disabled=false;if(dialog.open)close();void refresh();}});
  void refresh();
}
if(typeof document!=='undefined'&&document.getElementById('clear-form'))setup();
