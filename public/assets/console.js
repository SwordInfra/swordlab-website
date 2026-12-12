import {initializeAuthenticatedRetain} from './orna-retain.js';
import {setCopy} from './site-copy.mjs';
const message=document.getElementById('console-message');
const retry=document.getElementById('console-retry');
const products=document.getElementById('console-products');
let busy=false;
const card=document.getElementById('orna-product-card'),status=document.getElementById('orna-product-status'),description=document.getElementById('orna-product-description'),action=document.getElementById('orna-product-action');
const base='/api/products/orna/admission/v1';
const states={
 not_applied:['Not applied','Request Early Access and activate Orna when invited.','Join the waitlist','/products/orna/early-access/'],
 pending:['Awaiting approval','Your application is awaiting approval. Keep an eye on your inbox.','On the waitlist',null],
 approved:['Invited','Your access is ready. Activate Orna to get started.','Activate Orna','/products/orna/activate/'],
 activated:['Activated','Manage your reading experience and cloud synchronization.','Manage product','/console/orna/'],
 expired:['Invitation expired','Your invitation has expired. Contact SwordLab for a new one.','Contact SwordLab','mailto:contact@swordlab.dev'],
 revoked:['Invitation revoked','This invitation is no longer valid. Contact SwordLab.','Contact SwordLab','mailto:contact@swordlab.dev'],
 open:['Open access','Activate now to start using Orna.','Activate Orna','/products/orna/activate/']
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
 setCopy(status,copy[0]);setCopy(description,copy[1]);setCopy(action,copy[2]);
 action.classList.toggle('primary',['approved','open'].includes(state));
 action.classList.toggle('disabled',!copy[3]);
 if(copy[3]){action.href=copy[3];action.removeAttribute('aria-disabled');}
 else{action.removeAttribute('href');action.setAttribute('aria-disabled','true');}
 action.removeAttribute('aria-label');
 if(!value||state==='activated')globalThis.SwordLabI18n?.bindAttribute(action,'aria-label','Manage Orna');
 card.querySelector('.product-card-footer svg').hidden=['approved','open'].includes(state)||!copy[3];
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
