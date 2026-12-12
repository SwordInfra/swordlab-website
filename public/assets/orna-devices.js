import {initializeAuthenticatedRetain} from './orna-retain.js';
import {setCopy} from './site-copy.mjs';
const $=id=>document.getElementById(id);
const path='/api/products/orna/devices',dialog=$('device-dialog'),list=$('device-list');
let selected=null,busy=false,current=null;
const element=(tag,cls,copy)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(copy)setCopy(el,copy);return el;};
const names={edge:'Microsoft Edge',chrome:'Google Chrome',other:'Browser'};
const systems={mac:'macOS',windows:'Windows',linux:'Linux',other:'Unknown'};
const locale=()=>globalThis.SwordLabI18n?.locale||document.documentElement.lang||'en';
const date=value=>Number.isFinite(value)?new Intl.DateTimeFormat(locale(),{dateStyle:'medium',timeStyle:'short'}).format(value):'—';
const say=(copy='')=>setCopy($('device-message'),copy);
async function request(body){
  const res=await fetch(path,{credentials:'same-origin',cache:'no-store',method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  if(res.status===403&&(await res.clone().json().catch(()=>null))?.error==='orna_activation_required'){location.replace('/products/orna/activate/?continue=devices');return null;}
  if(res.status===401){location.replace('/account/?product=orna&view=devices');return null;}
  if(!res.ok){const e=Error('Device request failed');e.status=res.status;throw e;}
  return res.json();
}
function render(data){
  current=data;
  $('device-content').hidden=false;
  setCopy($('device-count'),'{0} / {1}',data.online,data.limit);
  $('device-plan').textContent={free:'Free',plus:'Plus',pro:'Pro'}[data.plan]||'';
  $('device-progress').classList.toggle('quota-full',data.online>=data.limit);$('device-capacity').classList.toggle('quota-full',data.online>=data.limit);
  $('device-progress').max=data.limit;$('device-progress').value=Math.min(data.online,data.limit);
  if(data.online>=data.limit)setCopy($('device-capacity'),data.online>data.limit?'Above device limit':'Device limit reached');
  else setCopy($('device-capacity'),'{0} available slots',data.limit-data.online);
  list.replaceChildren();
  if(!data.devices.length){list.append(element('p','device-empty','No online devices'));return;}
  for(const device of data.devices){
    const row=element('article','device-row'),symbol=element('span','device-icon');
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.6');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
    const rect=document.createElementNS(svg.namespaceURI,'rect');rect.setAttribute('x','3');rect.setAttribute('y','3');rect.setAttribute('width','18');rect.setAttribute('height','13');rect.setAttribute('rx','2');
    const stand=document.createElementNS(svg.namespaceURI,'path');stand.setAttribute('d',device.platform==='mac'?'M3 19h18l1 2H2z':'M12 16v4m-5 0h10');svg.append(rect,stand);symbol.append(svg);
    const info=element('div','device-info'),heading=element('h3');
    setCopy(heading,'{0} · {1}',names[device.browser]||'Browser',systems[device.platform]||'Unknown');
    const ip=element('p','device-ip');setCopy(ip,'IP: {0}',device.ip||'—');
    const login=element('p','device-meta'),active=element('p','device-meta');
    setCopy(login,'Signed in: {0}',date(device.created_at));setCopy(active,'Last active: {0}',date(device.last_active_at));
    info.append(heading,ip,login,active);
    const remove=element('button','secondary device-remove','Remove');remove.type='button';remove.disabled=busy;
    remove.onclick=()=>{selected=device;setCopy($('device-dialog-name'),'{0} · {1} · {2}',names[device.browser]||'Browser',systems[device.platform]||'Unknown',device.ip||'—');dialog.showModal();$('device-cancel').focus();};
    row.append(symbol,info,remove);list.append(row);
  }
}
async function load(){
  if(busy)return;busy=true;$('device-retry').hidden=true;
  if(!current)say('Loading devices…');
  try{const value=await request();if(value){busy=false;render(value);say();void initializeAuthenticatedRetain();}}
  catch{say('Unable to load devices. Please retry.');$('device-retry').hidden=false;}
  finally{busy=false;}
}
$('device-retry').onclick=load;
$('device-cancel').onclick=()=>{selected=null;dialog.close();};
dialog.oncancel=()=>{selected=null;};
$('device-confirm').onclick=async()=>{
  if(!selected||busy)return;const id=selected.id;busy=true;$('device-confirm').disabled=true;$('device-cancel').disabled=true;
  try{if(await request({device_id:id})){selected=null;dialog.close();current=null;}}
  catch(e){selected=null;dialog.close();if(e.status!==404){say('Unable to remove device. Please retry.');$('device-retry').hidden=false;return;}}
  finally{busy=false;$('device-confirm').disabled=false;$('device-cancel').disabled=false;}
  await load();
};
await load();
setInterval(()=>{if(!document.hidden&&!dialog.open)void load();},15000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!dialog.open)void load();});
