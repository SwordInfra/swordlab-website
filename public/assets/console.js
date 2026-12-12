import {initializeAuthenticatedRetain} from './orna-retain.js';
import {setCopy} from './site-copy.mjs';
const message=document.getElementById('console-message');
const retry=document.getElementById('console-retry');
const products=document.getElementById('console-products');
let busy=false;
const card=document.getElementById('orna-product-action'),status=document.getElementById('orna-product-status'),label=document.getElementById('orna-product-action-label');
const base='/api/products/orna/admission/v1';
const states={
 not_applied:['Not applied','Join the waitlist','/products/orna/early-access/'],
 pending:['Awaiting approval','On the waitlist',null],
 approved:['Invited','Activate Orna','/products/orna/activate/'],
 activated:['Activated','Manage','/console/orna/'],
 expired:['Invitation expired','Contact SwordLab','mailto:contact@swordlab.dev'],
 revoked:['Invitation revoked','Contact SwordLab','mailto:contact@swordlab.dev'],
 open:['Open access','Activate Orna','/products/orna/activate/']
};
async function loadAdmission(){
 const config=await fetch(base+'/config',{credentials:'same-origin',cache:'no-store'});
 // The endpoint intentionally returns 404 before coordinated cutover.
 if(config.status===404)return null;
 if(!config.ok)throw Error('Admission unavailable');
 const response=await fetch(base+'/status',{credentials:'same-origin',cache:'no-store'});
 if(!response.ok)throw Error('Admission unavailable');
 return response.json();
}
function renderAdmission(value){
 const state=value?.mode==='open'&&value.status==='approved'?'open':value?.status;
 const copy=value?states[state]:states.activated;
 if(!copy)throw Error('Unknown admission state');
 card.dataset.admissionState=state||'legacy';
 status.hidden=!value;status.dataset.status=state||'activated';
 setCopy(status,copy[0]);setCopy(label,copy[1]);
 if(copy[2]){card.href=copy[2];card.removeAttribute('aria-disabled');}
 else{card.removeAttribute('href');card.setAttribute('aria-disabled','true');}
 const accessibleName=!value||state==='activated'?'Manage Orna':copy[1];
 if(globalThis.SwordLabI18n)globalThis.SwordLabI18n.bindAttribute(card,'aria-label',accessibleName);
 else card.setAttribute('aria-label',accessibleName);
 card.querySelector('.product-card-action svg').hidden=!copy[2];
 return !value||state==='activated';
}
async function load(){
  if(busy)return;
  busy=true;products.hidden=true;retry.hidden=true;message.hidden=false;setCopy(message,'Loading products…');message.dataset.tone='info';
  try{
    const response=await fetch('/api/auth/get-session',{credentials:'same-origin',cache:'no-store'});
    if(response.status===401){location.replace('/account/');return;}
    if(!response.ok)throw Error('Session unavailable');
    const session=await response.json();
    if(!session?.user?.emailVerified){location.replace('/account/');return;}
    const admission=await loadAdmission();const activated=renderAdmission(admission);
    products.hidden=false;message.hidden=true;if(activated)void initializeAuthenticatedRetain();
  }catch{setCopy(message,'Unable to load products. Please try again.');message.dataset.tone='error';retry.hidden=false;}
  finally{busy=false;}
}
retry.onclick=load;
window.addEventListener('pageshow',event=>{if(event.persisted)load();});
await load();
