import {setCopy} from './site-copy.mjs';
const $=id=>document.getElementById(id);
const toggle=$('reader-enabled'),message=$('reader-message'),retry=$('reader-retry'),info=$('reader-info'),hint=$('reader-hint');
const path='/api/products/orna/settings';
let version=null,enabled=false,eligible=false,busy=false;
function say(text){setCopy(message,text);message.hidden=!text;}
function render(data){
  if(typeof data.reader_enabled!=='boolean'||!(data.reader_preference_updated_at===null||Number.isSafeInteger(data.reader_preference_updated_at)))throw Error('Reader unavailable');
  version=data.reader_preference_updated_at;enabled=data.reader_enabled;
  eligible=Number.isSafeInteger(data.reader_entitled_until)&&data.reader_entitled_until>Date.now();
  toggle.checked=eligible&&enabled;
}
async function request(body){
  const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',
    ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  if(response.status===401){location.replace('/account/?product=orna');return null;}
  if(response.status===403&&(await response.clone().json().catch(()=>null))?.error==='orna_activation_required'){location.replace('/products/orna/activate/');return null;}
  if(!response.ok)throw Error('Reader unavailable');
  return response.json();
}
function refresh(){toggle.disabled=busy||!eligible;}
async function load(){
  busy=true;refresh();retry.hidden=true;say('Loading settings…');
  try{const value=await request();if(value){render(value);say('');}}
  catch{eligible=false;say('Unable to load settings. Please try again.');retry.hidden=false;}
  finally{busy=false;refresh();}
}
toggle.onchange=async()=>{
  if(busy||!eligible){toggle.checked=eligible&&enabled;return;}
  const next=toggle.checked;busy=true;refresh();retry.hidden=true;say('Saving…');
  try{
    const data=await request({reader_enabled:next,expected_reader_updated_at:version});
    if(data){render(data);say('Changes saved.');setTimeout(()=>{if(!busy&&!retry.hidden)return;if(!busy)say('');},3000);}
  }catch{toggle.checked=enabled;eligible=false;say('Unable to save settings. Please retry.');retry.hidden=false;}
  finally{busy=false;refresh();}
};
function showInfo(open){hint.hidden=!open;info.setAttribute('aria-expanded',String(open));}
info.onclick=()=>showInfo(hint.hidden);
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!hint.hidden){showInfo(false);info.focus();}});
retry.onclick=load;
await load();
