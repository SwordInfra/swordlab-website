const $=id=>document.getElementById(id);
const form=$('sync-form'), options=$('sync-options'), save=$('sync-save'), retry=$('sync-retry'), message=$('sync-message');
let current=null,busy=false;
const path='/api/products/orna/settings';
function signIn(){location.replace('/account/?product=orna');}
function say(text,tone='info'){message.textContent=text;message.hidden=!text;message.dataset.tone=tone;}
async function request(body){
  const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  if(response.status===401){signIn();return null;}
  if(!response.ok)throw Error('Settings unavailable');
  const value=await response.json();
  if(!['off','orna_cloud'].includes(value.sync_mode))throw Error('Unsupported settings');
  return value;
}
function render(value){
  current=value.sync_mode;
  for(const input of form.querySelectorAll('input[type=radio]')){
    input.checked=input.value===current;
    input.disabled=!['off','orna_cloud'].includes(input.value)||!value.providers?.some(p=>p.mode===input.value&&p.available);
  }
  $('sync-panel').hidden=false;options.disabled=false;save.disabled=true;
}
async function load(){
  if(busy)return;busy=true;options.disabled=true;save.disabled=true;retry.hidden=true;say('Loading settings…');
  try{const value=await request();if(value){render(value);say('');}}
  catch{say('Unable to load settings. Please try again.','error');retry.hidden=false;}
  finally{busy=false;}
}
form.onchange=()=>{save.disabled=busy||form.elements.sync_mode.value===current||!['off','orna_cloud'].includes(form.elements.sync_mode.value);};
form.onsubmit=async event=>{
  event.preventDefault();if(busy||save.disabled)return;
  const mode=form.elements.sync_mode.value;if(!['off','orna_cloud'].includes(mode))return;
  busy=true;options.disabled=true;save.disabled=true;say('Saving…');
  try{const value=await request({sync_mode:mode});if(value){render(value);say('Changes saved.','success');}}
  catch{say('Unable to save settings. Reload to confirm the current mode.','error');retry.hidden=false;}
  finally{busy=false;}
};
retry.onclick=load;
await load();
