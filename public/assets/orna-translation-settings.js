import {setCopy} from './site-copy.mjs';
const $=id=>document.getElementById(id);
const form=$('translation-form'),model=$('translation-model'),key=$('translation-key'),hint=$('translation-key-hint'),message=$('translation-message'),retry=$('translation-retry'),remove=$('translation-remove');
const path='/api/products/orna/translation/config';
let configured=false,busy=false,loaded=false;
const say=source=>{setCopy(message,source);message.hidden=!source;};
function render(data){
 if(typeof data.configured!=='boolean'||data.configured&&typeof data.model!=='string')throw Error();
 configured=data.configured;loaded=true;form.hidden=false;model.value=data.model||'deepseek-flash';
 key.value='';key.required=!configured;remove.hidden=!configured;
 setCopy(hint,configured?'Key saved. Leave blank to keep the existing key.':'Enter your own API key.');
}
function refresh(){for(const el of form.querySelectorAll('input,button'))el.disabled=busy||!loaded;}
async function request(method='GET',body){
 const response=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 if(response.status===401){location.replace('/account/?product=orna&view=reading');return null;}
 if(response.status===403&&(await response.clone().json().catch(()=>null))?.error==='orna_activation_required'){location.replace('/products/orna/activate/?continue=reading');return null;}
 if(!response.ok)throw Error(response.status===400?'invalid':'unavailable');
 return response.json();
}
async function run(method,body){
 if(busy)return;busy=true;refresh();retry.hidden=true;say(method==='GET'?'Loading settings…':'Saving…');
 try{const data=await request(method,body);if(data){render(data);say(method==='GET'?'':method==='DELETE'?'Key removed.':'Changes saved.');}}
 catch(error){say(error.message==='invalid'?'Check the API key and model name.':'Unable to save or load translation settings. Please retry.');retry.hidden=false;}
 finally{busy=false;refresh();}
}
form.onsubmit=e=>{e.preventDefault();const value=key.value.trim();void run('POST',{model:model.value.trim(),...(value?{api_key:value}:{})});};
remove.onclick=()=>{if(configured)void run('DELETE');};
retry.onclick=()=>run('GET');
await run('GET');
