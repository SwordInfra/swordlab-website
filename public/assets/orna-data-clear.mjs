import {setCopy} from './site-copy.mjs';
const path='/api/products/orna/data/v1/clear';
const allData='all_reading_data',legacy='cloud_only';
const safeCount=n=>Number.isSafeInteger(n)&&n>=0;
export function remainingCount(state){
  const r=state?.remaining;
  if(typeof state?.user_id!=='string'||!state.user_id.trim()||![allData,legacy].includes(state.scope))throw Error('clear_unavailable');
  if(!r||!['catalog','progress','uploads','activity'].every(k=>safeCount(r[k]))||!safeCount(r.catalog+r.progress+r.uploads+r.activity)||typeof state.clearing!=='boolean'||!safeCount(state.reset_version))throw Error('clear_unavailable');
  return r.catalog+r.progress+r.uploads+r.activity;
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
    if(next.user_id!==start.user_id||next.scope!==start.scope||next.reset_version!==start.reset_version||remainingCount(next)>remainingCount(state)||(next.clearing&&remainingCount(next)===remainingCount(state))||(!next.clearing&&remainingCount(next)!==0))throw Error('clear_unavailable');
    state=next;onProgress(state,initial);
  }
  return state;
}
const messages={clear_password_invalid:'Incorrect password. Please try again.',rate_limited:'Too many attempts. Please try again later.',clear_changed:'Cloud data changed. Reload and try again.',clear_authorization_invalid:'Clear authorization expired. Confirm your password again.'};
async function request(url,body,signal){
  const response=await (globalThis.ornaRead??fetch)(url,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),signal});
  if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(response.status===401?'sign_in_required':data.error||'clear_unavailable');}
  return response.json();
}
function setup(){
  const $=id=>document.getElementById(id),card=$('clear-card'),action=$('clear-action'),dialog=$('clear-verify'),form=$('clear-form'),password=$('clear-password'),submit=$('clear-submit'),download=$('data-download');
  const scopeCopy=document.querySelectorAll('[data-clear-scope]');
  // Keep the first verified account for this page in memory, including across bfcache restores.
  let owner=null,state=null,token=null,active=null,initial=0,failed=false;
  const say=(el,text,tone='info')=>{setCopy(el,text);el.hidden=!text;el.dataset.tone=tone;};
  const authRedirect=()=>location.replace('/account/?product=orna&view=data');
  function render(){
    if(!state)return;
    const count=remainingCount(state);
    for(const el of scopeCopy)el.hidden=el.dataset.clearScope!==state.scope;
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
  let reading;
  function refresh(warm=false){
    if(!reading)reading=readStatus(warm).finally(()=>{reading=null;});
    return reading;
  }
  async function readStatus(warm){
    if(!warm)action.disabled=true;
    try{
      const next=await request(path),count=remainingCount(next);
      // A previous cloud-only clear can be resumed, never started. Require matching confirmation copy.
      if((next.scope===legacy&&!next.clearing)||!dialog.querySelector('[data-clear-scope="'+next.scope+'"]'))throw Error('clear_unavailable');
      if(owner!==null&&owner!==next.user_id)throw Error('clear_account_changed');
      owner=next.user_id;state=next;initial=count;render();return true;
    }
    catch(e){
      if(e.message==='sign_in_required'){authRedirect();return false;}
      const switched=e.message==='clear_account_changed';
      state=null;token=null;failed=false;card.hidden=false;action.disabled=switched;
      $('clear-progress').hidden=true;
      setCopy(action,switched?'Clear':'Retry');
      say($('clear-message'),switched?'Your signed-in account changed. Reload the page to continue.':'Unable to clear cloud data. Please try again.','error');
      return false;
    }
  }
  function close(){password.value='';dialog.close();action.focus();}
  function show(){say($('clear-verify-message'),'');dialog.showModal();password.focus();dialog.scrollTop=0;}
  async function execute(start,controller,baseline=remainingCount(start)){
    token=start.token;state=start;initial=baseline;failed=false;render();
    try{
      const done=await runClear(start,(token,signal)=>request(path+'/batch',{token},signal),next=>{state=next;render();},controller.signal);
      state=done;token=null;failed=false;
      if(done.scope===legacy&&!(await refresh()))return;
      say($('clear-message'),done.scope===legacy?'Cloud data cleared. Cloud Sync is off. Remaining storage copies will be cleaned up.':'Cloud data cleared. Devices will apply the change when they next connect. Cloud Sync settings stay the same.','success');
    }catch(e){
      if(controller.signal.aborted)return;
      if(e.message==='sign_in_required'){authRedirect();return;}
      if(['clear_authorization_invalid','clear_changed'].includes(e.message))token=null;
      failed=true;say($('clear-message'),messages[e.message]||'Unable to clear cloud data. Please try again.','error');
    }finally{if(active===controller){active=null;render();}}
  }
  action.addEventListener('click',async()=>{
    if(active)return;
    if(!state){await refresh();return;}
    if(failed&&token&&state.clearing){const controller=new AbortController();active=controller;say($('clear-message'),'');await execute({...state,token},controller,initial);return;}
    const previous=state;
    if(!(await refresh()))return;
    if(state.scope!==previous.scope||state.clearing!==previous.clearing||state.reset_version!==previous.reset_version){
      say($('clear-message'),messages.clear_changed,'error');return;
    }
    if(!main.hidden&&!dialog.open)show();
  });
  $('clear-cancel').addEventListener('click',()=>{if(!active)close();});
  dialog.addEventListener('cancel',event=>{event.preventDefault();if(!active)close();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(active||!state||!dialog.open)return;
    const controller=new AbortController();active=controller;password.disabled=true;submit.disabled=true;$('clear-cancel').disabled=true;render();
    try{
      const promise=request(path,{password:password.value,confirm:true,scope:state.scope,expected_user_id:owner,expected_clearing:state.clearing,reset_version:state.reset_version,settings_updated_at:state.settings_updated_at},controller.signal);password.value='';
      const started=await promise;
      if(started.user_id!==owner||started.scope!==state.scope)throw Error('clear_changed');
      close();say($('clear-message'),'');await execute(started,controller);
    }catch(e){
      if(controller.signal.aborted)return;
      if(e.message==='sign_in_required'){authRedirect();return;}
      if(e.message==='clear_changed'){
        // Never reuse a password prompt after another session changes the operation.
        close();token=null;failed=false;
        if(await refresh())say($('clear-message'),messages.clear_changed,'error');
      }else say($('clear-verify-message'),messages[e.message]||'Unable to clear cloud data. Please try again.','error');
    }
    finally{if(active===controller)active=null;password.disabled=false;submit.disabled=false;$('clear-cancel').disabled=false;render();}
  });
  const main=card.closest('main');
  main.ornaView={
    leave(){
      active?.abort();active=null;token=null;failed=false;password.value='';
      main.cancelExport?.();
    },
    refresh(warm){
      if(!warm)card.hidden=true;
      return refresh(warm);
    }
  };
  window.addEventListener('pagehide',()=>active?.abort());
  window.addEventListener('pageshow',event=>{if(event.persisted){active=null;token=null;failed=false;password.disabled=false;submit.disabled=false;$('clear-cancel').disabled=false;if(dialog.open)close();void refresh();}});
  void refresh();
}
if(typeof document!=='undefined'&&document.getElementById('clear-form'))setup();
