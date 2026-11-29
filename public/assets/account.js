const $=id=>document.getElementById(id);
const params=new URLSearchParams(location.search);
const authorize=Object.fromEntries(['client_id','redirect_uri','state','code_challenge','code_challenge_method'].map(key=>[key,params.get(key)]));
const hasAuthorization=!!authorize.client_id;
const resetToken=params.get('token');
const form=$('account-form');
const fields=form.elements;
let mode='login', config={}, widget=null, busy=false, challengeLoading=null;
const message=text=>{$('account-message').textContent=text;$('account-message').hidden=!text;};
async function api(path,body){
  const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok){const err=new Error('Request failed');err.status=response.status;throw err;}
  return data;
}
async function renderChallenge(){
  if(mode!=='signup'||!config.registrationAvailable)return;
  if(!challengeLoading)challengeLoading=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload=resolve;script.onerror=reject;document.head.append(script);
  });
  await challengeLoading;
  if(mode==='signup'&&widget===null)widget=window.turnstile.render('#turnstile',{sitekey:config.turnstileSiteKey});
}
function show(next){
  if(widget!==null){window.turnstile.remove(widget);widget=null;}
  mode=next;message('');
  const signup=mode==='signup',reset=mode==='reset',forgot=mode==='forgot',resend=mode==='resend';
  $('account-title').textContent={login:'Sign in',signup:'Create an account',reset:'Choose a new password',forgot:'Reset your password',resend:'Verify your email'}[mode];
  $('name-label').hidden=!signup;fields.name.required=signup;
  $('email-label').hidden=reset;fields.email.required=!reset;
  $('password-label').hidden=forgot||resend;fields.password.required=!forgot&&!resend;
  fields.password.minLength=signup||reset?12:0;fields.password.autocomplete=signup||reset?'new-password':'current-password';
  fields.password.value='';
  $('turnstile').hidden=!signup;form.hidden=false;$('account-links').hidden=false;$('signed-in').hidden=true;
  $('mode-toggle').textContent=mode==='login'?'Create an account':'Back to sign in';
  $('mode-toggle').hidden=mode==='login'&&!config.registrationAvailable;
  $('forgot').hidden=mode!=='login';$('resend').hidden=mode!=='login';
  form.querySelector('button[type=submit]').textContent={login:'Sign in',signup:'Create account',reset:'Set password',forgot:'Send reset email',resend:'Send verification email'}[mode];
  if(signup)renderChallenge().catch(()=>message('Security check unavailable. Please try again.'));
}
function profile(user){
  $('account-title').textContent='Your account';$('account-intro').textContent='One account for SwordLab products.';
  $('account-profile').textContent=user.name+' · '+user.email;
  form.hidden=true;$('account-links').hidden=true;$('signed-in').hidden=false;$('authorize-panel').hidden=!hasAuthorization;
}
$('mode-toggle').onclick=()=>show(mode==='login'?'signup':'login');
$('forgot').onclick=()=>show('forgot');$('resend').onclick=()=>show('resend');
$('signout').onclick=async()=>{try{await api('/api/auth/sign-out',{});show('login');}catch{message('Unable to sign out. Try again.');}};
$('authorize').onclick=async()=>{
  $('authorize').disabled=true;
  try{
    const {redirect}=await api('/api/account/authorize',authorize);
    const target=new URL(redirect);
    if(target.origin!=='https://'+authorize.client_id+'.chromiumapp.org'||target.pathname!=='/swordlab'||target.searchParams.get('state')!==authorize.state)throw new Error('Invalid callback');
    location.assign(target.href);
  }catch{message('Unable to connect WebLibrary. Restart sign-in from the extension.');$('authorize').disabled=false;}
};
form.onsubmit=async event=>{
  event.preventDefault();if(busy)return;busy=true;
  const submit=form.querySelector('button[type=submit]');submit.disabled=true;message('');
  const email=fields.email.value.trim(),password=fields.password.value;
  try{
    if(mode==='signup'){
      const token=widget!==null?window.turnstile.getResponse(widget):'';
      if(!token){message('Complete the security check first.');return;}
      await api('/api/auth/sign-up/email',{name:fields.name.value.trim(),email,password,turnstileToken:token});
      show('login');message('Check your inbox for a verification link. Then return here to sign in.');
    }else if(mode==='forgot'||mode==='resend'){
      await api('/api/auth/'+(mode==='forgot'?'request-password-reset':'send-verification-email'),{email});
      show('login');message('If your account is eligible, an email is on its way.');
    }else if(mode==='reset'){
      await api('/api/auth/reset-password',{newPassword:password,token:resetToken});
      show('login');message('Password updated. Sign in with your new password.');
    }else{
      await api('/api/auth/sign-in/email',{email,password});
      const session=await api('/api/auth/get-session');
      if(!session?.user?.emailVerified)throw new Error('Unverified');
      profile(session.user);
    }
  }catch(error){
    message(error.status===429?'Too many attempts. Please try again later.':mode==='login'?'Unable to sign in. Check your credentials and verify your email.':'Unable to complete the request. Please try again.');
    if(widget!==null)window.turnstile.reset(widget);
  }finally{busy=false;submit.disabled=false;}
};
(async()=>{
  try{
    config=await api('/api/account/config');
    if(resetToken){history.replaceState(null,'','/account/');show('reset');return;}
    const session=await api('/api/auth/get-session');
    if(session?.user?.emailVerified)profile(session.user);
    else{show('login');if(params.has('error'))message('This account link is invalid or expired. Please request a new one.');else if(params.get('verified')==='1')message('Email verified. You can now sign in.');}
  }catch{show('login');message('The account service is currently unavailable. Please try again later.');}
})();
