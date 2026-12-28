import {initializeAuthenticatedRetain} from './orna-retain.js';
import {setCopy} from './site-copy.mjs';
const $=id=>document.getElementById(id);
const path='/api/products/orna/devices',dialog=$('device-dialog'),list=$('device-list');
let selected=null,busy=false,current=null;
const element=(tag,cls,copy)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(copy)setCopy(el,copy);return el;};
const names={orna:'Orna',edge:'Microsoft Edge',chrome:'Google Chrome',other:'Browser'};
const systems={ios:'iPhone',ipados:'iPad',mac:'macOS',windows:'Windows',linux:'Linux',other:'Unknown'};
const locale=()=>globalThis.SwordLabI18n?.locale||document.documentElement.lang||'en';
const date=value=>Number.isFinite(value)?new Intl.DateTimeFormat(locale(),{dateStyle:'medium',timeStyle:'short'}).format(value):'—';
const say=(copy='')=>setCopy($('device-message'),copy);
async function request(body){
  const res=await (globalThis.ornaRead??fetch)(path,{credentials:'same-origin',cache:'no-store',method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  if(res.status===403&&(await res.clone().json().catch(()=>null))?.error==='orna_activation_required'){location.replace('/products/orna/activate/?continue=devices');return null;}
  if(res.status===401){location.replace('/account/?product=orna&view=devices');return null;}
  if(!res.ok){const e=Error('Device request failed');e.status=res.status;throw e;}
  return res.json();
}
// Platform is known, but the actual computer form factor is not.
function deviceIcon(platform){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  for(const [key,value] of Object.entries({viewBox:'0 0 24 24','aria-hidden':'true',fill:'none',stroke:'currentColor','stroke-width':'1.6','stroke-linecap':'round','stroke-linejoin':'round'}))svg.setAttribute(key,value);
  const rect=document.createElementNS(svg.namespaceURI,'rect');
  if(platform==='ios'||platform==='ipados'){
    const phone=platform==='ios';
    for(const [key,value] of Object.entries({x:phone?'6':'4',y:'2',width:phone?'12':'16',height:'20',rx:'3'}))rect.setAttribute(key,value);
    const bar=document.createElementNS(svg.namespaceURI,'path');
    bar.setAttribute('d','M10 19h4');svg.append(rect,bar);return svg;
  }
  for(const [key,value] of Object.entries({x:'3',y:'3',width:'18',height:'13',rx:'2'}))rect.setAttribute(key,value);
  const stand=document.createElementNS(svg.namespaceURI,'path');
  stand.setAttribute('d',platform==='mac'?'M3 19h18l1 2H2z':'M12 16v4m-5 0h10');svg.append(rect,stand);return svg;
}
function updateTimes(){
  const now=Date.now();
  for(const el of list.querySelectorAll('time[data-timestamp]')){
    const timestamp=Number(el.dataset.timestamp),absolute=date(timestamp);
    el.title=absolute;
    if(el.dataset.relative==='true'){
      const seconds=Math.max(0,Math.floor((now-timestamp)/1000));
      if(seconds<60)el.textContent=globalThis.SwordLabI18n?.t('Just now')||'Just now';
      else{
        const [unit,divisor]=seconds<3600?['minute',60]:seconds<86400?['hour',3600]:['day',86400];
        el.textContent=new Intl.RelativeTimeFormat(locale(),{numeric:'always'}).format(-Math.floor(seconds/divisor),unit);
      }
      el.setAttribute('aria-label',absolute);
    }else el.textContent=absolute;
  }
}
function timeElement(timestamp,relative=false){
  const el=element('time');
  if(Number.isFinite(timestamp)&&Number.isFinite(new Date(timestamp).getTime())){
    el.dateTime=new Date(timestamp).toISOString();el.dataset.timestamp=String(timestamp);el.dataset.relative=String(relative);
  }else el.textContent='—';
  return el;
}
function render(data){
  current=data;
  $('device-content').hidden=false;
  $('device-online').textContent=String(data.online);
  $('device-limit').textContent='/ '+data.limit;
  $('device-plan').dataset.plan=data.plan;
  $('device-plan').textContent={free:'Orna Free',plus:'Orna Plus',pro:'Orna Pro'}[data.plan]||'';
  const full=data.online>=data.limit;
  for(const id of ['device-progress','device-capacity','device-count'])$(id).classList.toggle('quota-full',full);
  $('device-progress').max=data.limit;$('device-progress').value=Math.min(data.online,data.limit);
  if(full)setCopy($('device-capacity'),data.online>data.limit?'Above device limit':'Device limit reached');
  else setCopy($('device-capacity'),'{0} available slots',data.limit-data.online);
  $('device-limit-note').hidden=!full;
  if(full)setCopy($('device-limit-note'),data.online===data.limit?'Remove a device to sign in on another device.':'Remove enough devices to free a slot before signing in on another device.');
  list.replaceChildren();
  if(!data.devices.length){list.append(element('p','device-empty','No online devices'));return;}
  for(const device of data.devices){
    const row=element('article','device-row'),symbol=element('span','device-icon');
    symbol.append(deviceIcon(device.platform));
    const info=element('div','device-info'),heading=element('h3');
    setCopy(heading,'{0} · {1}',names[device.browser]||'Browser',systems[device.platform]||'Unknown');
    const ip=element('p','device-ip');setCopy(ip,'IP: {0}',device.ip||'—');
    const login=element('p','device-meta device-login');
    login.append(element('span',null,'Sign-in time'),document.createTextNode(' · '),timeElement(device.created_at));
    const active=element('div','device-active');
    active.append(element('span',null,'Last active'),timeElement(device.last_active_at,true));
    info.append(heading,ip,login);
    const remove=element('button','primary device-remove','Remove');remove.type='button';remove.disabled=busy;
    remove.onclick=()=>{
      if(busy)return;
      selected=device;
      $('device-dialog-icon').replaceChildren(deviceIcon(device.platform));
      setCopy($('device-dialog-name'),'{0} · {1}',names[device.browser]||'Browser',systems[device.platform]||'Unknown');
      setCopy($('device-dialog-ip'),'IP: {0}',device.ip||'—');
      dialog.showModal();$('device-cancel').focus();
    };
    row.append(symbol,info,active,remove);list.append(row);
  }
  updateTimes();
}
async function load(){
  if(busy)return;busy=true;$('device-retry').hidden=true;
  if(!current)say('Loading devices…');
  try{const value=await request();if(value){busy=false;render(value);say();void initializeAuthenticatedRetain();}}
  catch{if(main.hidden||!current)$('device-content').hidden=true;say('Unable to load devices. Please retry.');$('device-retry').hidden=false;}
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
new MutationObserver(updateTimes).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
const main=list.closest('main');
main.ornaView={refresh(warm){
  if(!warm&&!busy){current=null;$('device-content').hidden=true;}
  return load();
}};
await load();
setInterval(()=>{if(!main.hidden&&!document.hidden&&!dialog.open)void load();},15000);
document.addEventListener('visibilitychange',()=>{if(!main.hidden&&!document.hidden&&!dialog.open)void load();});
