import {initializeAuthenticatedRetain} from './orna-retain.js';
import {setCopy} from './site-copy.mjs';
const message=document.getElementById('console-message');
const retry=document.getElementById('console-retry');
const products=document.getElementById('console-products');
let busy=false;
async function load(){
  if(busy)return;
  busy=true;products.hidden=true;retry.hidden=true;message.hidden=false;setCopy(message,'Loading products…');message.dataset.tone='info';
  try{
    const response=await fetch('/api/auth/get-session',{credentials:'same-origin',cache:'no-store'});
    if(response.status===401){location.replace('/account/');return;}
    if(!response.ok)throw Error('Session unavailable');
    const session=await response.json();
    if(!session?.user?.emailVerified){location.replace('/account/');return;}
    products.hidden=false;message.hidden=true;void initializeAuthenticatedRetain();
  }catch{setCopy(message,'Unable to load products. Please try again.');message.dataset.tone='error';retry.hidden=false;}
  finally{busy=false;}
}
retry.onclick=load;
window.addEventListener('pageshow',event=>{if(event.persisted)load();});
await load();
