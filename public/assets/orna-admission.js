import {setCopy} from './site-copy.mjs';
const $=id=>document.getElementById(id),base='/api/products/orna/admission/v1';
const fragment=new URLSearchParams(location.hash.slice(1));
const invitationHint=new URLSearchParams(location.search).get('invited')==='1';
let token=fragment.get('waitlist')||'',invited=fragment.has('waitlist'),user=null,status=null,mode=null,busy=false,challenge='',widget=null;
if(invited)history.replaceState(null,'',location.pathname+location.search);
window.addEventListener('hashchange',()=>{if(new URLSearchParams(location.hash.slice(1)).has('waitlist'))location.reload();});
const form=$('admission-form'),submit=$('admission-submit'),card=$('admission-card');
const controls=['form','identity','trial','actions','signin','signup','activate','install','manage','back','contact','retry','links','existing','login','switch','icon'];
function show(id,visible=true){$('admission-'+id).hidden=!visible;}
function say(copy=''){const el=$('admission-message');setCopy(el,copy);el.hidden=!copy;el.dataset.tone='error';}
async function api(path,body){
 const res=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 if(!res.ok){const e=Error('request_failed');e.status=res.status;throw e;}
 return res.json();
}
const read=op=>api(base+'/'+op);
const post=(op,body)=>api(base+'/'+op,body);
const icons={check:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'};
function icon(kind){$('admission-icon').innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[kind]+'</svg>';show('icon');}
function identity(email=user?.email){if(email){$('admission-address').textContent=email;show('identity');}}
function actions(...ids){show('actions');for(const id of ids)show(id);}
function links(switchAccount=false){show('links');show('existing',!switchAccount);show('login',!switchAccount);show('switch',switchAccount);}
function render(state,title,description){
 card.dataset.state=state;for(const id of controls)show(id,false);say();
 setCopy($('admission-title'),title);setCopy($('admission-description'),description);
}
function sync(){submit.disabled=busy||(!user&&!challenge);$('admission-activate').disabled=busy;$('admission-switch').disabled=busy;}
async function turnstile(){
 const config=await api('/api/account/config');
 if(!config.registrationAvailable||!config.turnstileSiteKey)throw Error('unavailable');
 if(!window.turnstile)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';script.onload=resolve;script.onerror=reject;document.head.append(script);});
 widget=window.turnstile.render('#admission-turnstile',{sitekey:config.turnstileSiteKey,'refresh-expired':'auto',callback:t=>{challenge=t;sync();},'expired-callback':()=>{challenge='';sync();},'error-callback':()=>{challenge='';sync();say('Security check failed. Please refresh the page and try again.');}});
}
async function application(){
 render('apply','Early Access to Orna','Join the waitlist. We’ll email you an invitation when access is available.');
 show('form');$('admission-email-label').hidden=!!user;$('admission-email').disabled=!!user;$('admission-email').required=!user;
 $('admission-turnstile').hidden=!!user;identity();if(!user)links();sync();
 if(!user)await turnstile();
}
function submitted(email){render('submitted','You’re on the waitlist','We’ll send you an invitation when access is available.');icon('check');identity(email);actions('back');}
function pending(){render('pending','Awaiting approval','We’ll email you when access is available.');icon('clock');identity();actions('back');}
function recovery(state){
 const copy={expired:['Invitation expired','Contact SwordLab for a new invitation.'],revoked:['Invitation revoked','This invitation is no longer valid. Contact SwordLab.'],wrong:['Account mismatch','Sign in with the email that received the invitation.']};
 render(state,...copy[state]);icon('lock');
 if(state==='wrong'){identity();links(true);}else actions('contact');
}
function offer(){
 const open=mode==='open';
 const hint=invited||invitationHint;
 $('admission-signin').href='/account/?product=orna&view=activation'+(hint?'&invited=1':'');
 $('admission-signup').href='/account/?mode=signup&product=orna&view=activation'+(hint?'&invited=1':'');
 render(user?'approved':'guest',open?'Activate Orna':'You’re invited to Orna',user?(open?'Activate now to start using Orna.':'Activate Orna and start your reading journey.'):'Sign in or create a SwordLab account, then activate Orna.');
 identity();show('trial');if(user){actions('activate');links(true);}else actions('signin','signup');
}
async function activated(fresh=false){
 const intent=new URLSearchParams(location.search);const q=new URLSearchParams();
 if(['plus','pro'].includes(intent.get('plan')))q.set('plan',intent.get('plan'));
 if(/^txn_[A-Za-z0-9_]{1,96}$/.test(intent.get('_ptxn')||''))q.set('_ptxn',intent.get('_ptxn'));
 $('admission-manage').href=intent.get('continue')==='reading'?'/console/orna/reading/':
  intent.get('continue')==='authorizations'?'/console/orna/authorizations/':
  intent.get('continue')==='devices'?'/console/orna/devices/':
  intent.get('continue')==='subscription'?'/console/orna/subscription/'+(q.size?'?'+q:''):'/console/orna/';
 render('activated','Welcome to Orna',fresh?'Orna is activated.':'Your Orna product is ready.');icon('check');actions('install','manage');
 if(fresh){try{const rights=await api('/api/products/orna/billing/v1/entitlements');if(rights.trial?.status==='active')setCopy($('admission-description'),'Orna is activated. Your 7-day Pro trial has started.');}catch{/* Activation already succeeded. */}}
}
function unavailable(){render('unavailable','Orna Early Access','Unable to load products. Please try again.');actions('retry','back');}
async function load(){
 try{
  const config=await read('config');mode=config.mode;if(!['waitlist','open'].includes(mode))throw Error('invalid_mode');
  user=(await api('/api/auth/get-session'))?.user||null;if(!user?.emailVerified)user=null;
  if(user){status=await read('status');if(status.status==='activated'){token='';await activated();return;}}
  if(invited&&mode==='waitlist'){
   try{await post('invitation',{token});}catch(e){if(e.status===403){token='';recovery('expired');return;}throw e;}
   if(user&&status.status!=='approved'){recovery('wrong');return;}
   offer();return;
  }
  if(mode==='open'){offer();return;}
  if(user&&status.status==='approved'){offer();return;}
  if(user&&invitationHint&&!['expired','revoked'].includes(status.status)){recovery('wrong');return;}
  if(user&&status.status==='pending'){pending();return;}
  if(user&&['expired','revoked'].includes(status.status)){recovery(status.status);return;}
  await application();
 }catch{unavailable();}
}
form.onsubmit=async e=>{
 e.preventDefault();if(busy||(!user&&!challenge))return;busy=true;sync();say();
 const email=user?user.email:$('admission-email').value.trim();
 try{await post('waitlist',user?{}:{email,turnstileToken:challenge});submitted(email);}
 catch(e){say(e.status===429?'Too many attempts. Please try again later.':'Unable to complete the request. Please try again.');if(widget!==null){challenge='';window.turnstile.reset(widget);}}
 finally{busy=false;sync();}
};
$('admission-activate').onclick=async()=>{
 if(busy||!user)return;busy=true;sync();say();
 try{await post('activate',token?{token}:{});token='';await activated(true);}
 catch(e){if(e.status===403){if(token){try{await post('invitation',{token});recovery('wrong');}catch{token='';recovery('expired');}}else await load();}else say('Unable to complete the request. Please try again.');}
 finally{busy=false;sync();}
};
$('admission-switch').onclick=async()=>{if(busy)return;busy=true;sync();try{await api('/api/auth/sign-out',{});token='';location.replace('/account/?product=orna&view=activation'+(invited||invitationHint?'&invited=1':''));}catch{say('Unable to sign out. Try again.');busy=false;sync();}};
$('admission-retry').onclick=()=>location.reload();
await load();
