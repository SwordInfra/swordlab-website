import {setCopy} from './site-copy.mjs';
const $=id=>document.getElementById(id);
const form=$('translation-form'),custom=$('translation-custom-model');
const key=$('translation-key'),toggle=$('translation-key-toggle');
const message=$('translation-message'),retry=$('translation-retry'),remove=$('translation-remove');
const path='/api/products/orna/translation/config';

// A non-modal, top-layer popover with native click-away and Escape dismissal.
function bindInfo(info){
  const hint=document.getElementById(info.getAttribute('popovertarget'));
  function positionHint(){
    if(!hint.matches(':popover-open'))return;
    const anchor=info.getBoundingClientRect(),gap=8,margin=12;
    const width=hint.offsetWidth,height=hint.offsetHeight;
    hint.style.left=Math.max(margin,Math.min(anchor.left+(anchor.width-width)/2,window.innerWidth-width-margin))+'px';
    hint.style.top=Math.max(margin,anchor.bottom+gap+height<=window.innerHeight-margin?anchor.bottom+gap:anchor.top-height-gap)+'px';
  }
  hint.addEventListener('toggle',event=>{
    info.setAttribute('aria-expanded',String(event.newState==='open'));
    positionHint();
  });
  window.addEventListener('resize',positionHint);
  window.addEventListener('scroll',positionHint,{passive:true,capture:true});
}
bindInfo($('ai-model-info'));

// The current API has one implicit provider. Keep display names, wire IDs
// and legacy aliases out of the form and preserve existing model IDs.
const providers=[{
  id:'deepseek',label:'DeepSeek',
  models:[
    {id:'deepseek-flash',label:'Flash',aliases:['deepseek-v4-flash']},
    {id:'deepseek-v4-pro',label:'Pro'}
  ]
}];
function picker(name,onSelect){
  const trigger=$('translation-'+name),label=$(trigger.id+'-value');
  const menu=$(trigger.getAttribute('aria-controls')),box=trigger.parentElement;
  let selected;
  function close(){
    menu.hidden=true;
    trigger.setAttribute('aria-expanded','false');
  }
  function select(choice){
    selected=choice;
    setCopy(label,choice.label);
    for(const option of menu.children)option.setAttribute('aria-selected',String(choice.id===option.value));
  }
  function reset(choices,choice){
    close();
    menu.replaceChildren(...choices.map(item=>{
      const option=document.createElement('button');
      option.type='button';option.tabIndex=-1;option.value=item.id;
      option.setAttribute('role','option');
      setCopy(option,item.label);
      option.onclick=()=>{
        close();trigger.focus({preventScroll:true});
        if(item!==selected){select(item);onSelect(item);}
      };
      return option;
    }));
    select(choice);
  }
  function open(){
    menu.hidden=false;
    trigger.setAttribute('aria-expanded','true');
    const bounds=trigger.getBoundingClientRect(),below=innerHeight-bounds.bottom;
    menu.toggleAttribute('data-above',below<menu.offsetHeight+10&&bounds.top>below);
    menu.querySelector('[aria-selected=true]').focus({preventScroll:true});
  }
  trigger.onclick=()=>menu.hidden?open():close();
  trigger.onkeydown=event=>{
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();open();}
  };
  menu.onkeydown=event=>{
    const options=[...menu.children],index=options.indexOf(event.target);
    if(event.key==='Escape'){event.preventDefault();close();trigger.focus();return;}
    const next={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:options.length-1}[event.key];
    if(Number.isInteger(next)){
      event.preventDefault();
      options[(next+options.length)%options.length].focus();
    }
  };
  box.addEventListener('focusout',e=>{if(!box.contains(e.relatedTarget))close();});
  document.addEventListener('pointerdown',e=>{if(!menu.hidden&&!box.contains(e.target))close();});
  return {reset,get value(){return selected.id;}};
}

let configured=false,busy=false,loaded=false;
let revealRequest,hideTimer,statusTimer;
function say(source){
  clearTimeout(statusTimer);
  setCopy(message,source);message.hidden=!source;
}
function visibility(visible){
  clearTimeout(hideTimer);
  key.type=visible?'text':'password';
  toggle.setAttribute('aria-pressed',String(visible));
  SwordLabI18n.bindAttribute(toggle,'aria-label',visible?'Hide API key':'Show API key');
  if(visible)hideTimer=setTimeout(conceal,30000);
}
function conceal(){
  revealRequest?.abort();revealRequest=null;
  toggle.removeAttribute('aria-busy');
  // A fetched key is display-only. Clear it instead of turning it into a draft.
  if(key.readOnly){key.value='';key.readOnly=false;}
  visibility(false);
}
function refresh(){
  for(const el of form.querySelectorAll('input,button'))el.disabled=busy||!loaded;
  toggle.disabled=busy||!loaded||(!configured&&!key.value);
  custom.disabled=busy||!loaded||custom.parentElement.hidden;
}
const provider=picker('provider',item=>{
  conceal();key.value='';resetModels(item);refresh();
});
const model=picker('model',choice=>{
  conceal();updateCustom(choice);refresh();
  if(!custom.disabled)custom.focus();
});
function updateCustom(choice){
  custom.parentElement.hidden=choice.id!=='';
  custom.required=choice.id==='';
}
function resetModels(item,saved){
  // Preserve legacy IDs when only the key changes.
  const choices=item.models.map(m=>m.aliases?.includes(saved)?{...m,id:saved}:m);
  choices.push({id:'',label:'Custom'});
  const choice=saved?choices.find(m=>m.id===saved)??choices.at(-1):choices[0];
  model.reset(choices,choice);
  custom.value=choice.id?'':saved;
  updateCustom(choice);
}
function render(data){
  if(typeof data.configured!=='boolean'||data.configured&&typeof data.model!=='string')throw Error();
  const current=providers.find(item=>item.id===(data.provider??providers[0].id));
  if(!current)throw Error();
  configured=data.configured;loaded=true;form.hidden=false;
  provider.reset(providers,current);resetModels(current,data.model);
  conceal();key.value='';key.required=!configured;key.placeholder=configured?'••••••••••••':'';
  remove.hidden=!configured;
}
async function request(method,body,url=path,signal){
  const response=await (globalThis.ornaRead??fetch)(url,{method,signal,credentials:'same-origin',cache:'no-store',redirect:'error',
    ...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  if(response.status===401){location.replace('/account/?product=orna&view=reading');return null;}
  if(response.status===403&&(await response.clone().json().catch(()=>null))?.error==='orna_activation_required'){location.replace('/products/orna/activate/?continue=reading');return null;}
  if(!response.ok)throw Error(response.status===400?'invalid':'unavailable');
  return response.json();
}
toggle.onclick=async()=>{
  if(key.type==='text'||revealRequest){conceal();return;}
  if(key.value){visibility(true);return;}
  if(!configured||busy)return;
  say('');
  const operation=new AbortController();
  revealRequest=operation;key.readOnly=true;toggle.setAttribute('aria-busy','true');
  try{
    const data=await request('POST',{},path+'/reveal',operation.signal);
    if(operation.signal.aborted)return;
    if(document.hidden||!data){conceal();return;}
    if(typeof data.api_key!=='string'||!data.api_key)throw Error();
    key.value=data.api_key;
    visibility(true);
  }catch{
    if(operation.signal.aborted)return;
    conceal();say('Unable to show the API key. Try again.');
  }finally{
    if(revealRequest===operation){revealRequest=null;toggle.removeAttribute('aria-busy');}
  }
};
key.addEventListener('input',()=>{if(!key.value)conceal();refresh();});
document.addEventListener('visibilitychange',()=>{if(document.hidden)conceal();});
window.addEventListener('pagehide',conceal);
form.addEventListener('keydown',event=>{if(event.key==='Escape')conceal();});
async function run(method,body,warm=false){
  if(busy)return;
  busy=true;conceal();refresh();retry.hidden=true;if(!warm)say(method==='GET'?'Loading settings…':'Saving…');
  try{
    const data=await request(method,body);
    if(data){
      render(data);
      say(method==='GET'?'':method==='DELETE'?'Key removed.':'Changes saved.');
      if(method!=='GET')statusTimer=setTimeout(()=>say(''),3000);
    }
  }catch(error){
    if(method==='GET')form.hidden=true;
    say(error.message==='invalid'?'Check the API key and model name.':'Unable to save or load AI model settings. Please retry.');
    retry.hidden=method!=='GET';
  }finally{busy=false;refresh();}
}
form.onsubmit=event=>{
  event.preventDefault();
  const value=key.readOnly?'':key.value.trim();
  void run('POST',{model:model.value||custom.value.trim(),...(value?{api_key:value}:{})});
};
remove.onclick=()=>{if(configured)void run('DELETE');};
retry.onclick=()=>run('GET');
form.closest('main').ornaView={
  leave(){
    conceal();key.value='';clearTimeout(statusTimer);
    for(const hint of form.closest('main').querySelectorAll(':popover-open'))hint.hidePopover();
  },
  refresh(warm){
    if(!warm&&!busy)form.hidden=true;
    return run('GET',undefined,warm);
  }
};
await run('GET');
