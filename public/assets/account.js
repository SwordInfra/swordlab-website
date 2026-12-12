import {setCopy,setRichCopy} from './site-copy.mjs';
import {accountCallbackDestination} from './orna-account-callback.mjs';
import {installProfile,createAccountMessage} from './profile.js';
const $=id=>document.getElementById(id);
const params=new URLSearchParams(location.search);
const authorize=Object.fromEntries(['client_id','redirect_uri','state','code_challenge','code_challenge_method'].map(key=>[key,params.get(key)]));
const hasAuthorization=!!authorize.client_id;
const returnToOrna=params.get('product')==='orna'&&!hasAuthorization;
const showProfile=params.get('view')==='profile'&&!hasAuthorization;
const resetToken=params.get('token');
const activationReturn=returnToOrna&&params.get('view')==='activation';
const invitedHint=activationReturn&&params.get('invited')==='1';
const installReturn=returnToOrna&&params.get('view')==='install';
const activationIntent=installReturn?{productIntent:'orna_install'}:activationReturn?{productIntent:'orna_activation',...(invitedHint?{invited:true}:{})}:{};
const form=$('account-form');
const fields=form.elements;
const invite=fields.inviteCode;
const needsInvitation=()=>mode==='signup'&&config.inviteRequired===true;
const submit=form.querySelector('button[type=submit]');
let mode='login', config={}, widget=null, busy=false, challengeLoading=null, verificationEmail='', challengeToken='', passwordValidated=false;
const message=createAccountMessage($('account-message'),()=>document.body.classList.contains('profile-page'));
async function api(path,body){
  const response=await fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok){const err=new Error('Request failed');err.status=response.status;err.code=data.code||data.error;throw err;}
  return data;
}
async function renderChallenge(){
  if(mode!=='signup'||!config.registrationAvailable)return;
  if(!challengeLoading)challengeLoading=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload=resolve;script.onerror=reject;document.head.append(script);
  });
  await challengeLoading;
  if(mode==='signup'&&widget===null)widget=window.turnstile.render('#turnstile',{
    sitekey:config.turnstileSiteKey,
    'refresh-expired':'auto',
    callback:token=>{if(mode==='signup'){challengeToken=token;syncSubmit();}},
    'expired-callback':()=>{challengeToken='';syncSubmit();},
    'error-callback':()=>{challengeToken='';syncSubmit();if(mode==='signup')message('Security check failed. Please refresh the page and try again.');}
  });
}
function available(){return config.accountAvailable===true&&(mode!=='signup'||config.registrationAvailable);}
function syncSubmit(){submit.disabled=busy||!available()||(mode==='signup'&&!challengeToken)||(needsInvitation()&&!/^[A-Z2-9]{24}$/.test(invite.value.trim().toUpperCase()));}
invite.addEventListener('input',syncSubmit);
function validatePassword(){
  const newPassword=mode==='signup'||mode==='reset';
  const invalid=newPassword&&fields.password.value.length<12;
  const showHint=passwordValidated&&invalid;
  $('password-hint').hidden=!showHint;
  if(showHint){fields.password.setAttribute('aria-invalid','true');fields.password.setAttribute('aria-describedby','password-hint');}
  else{fields.password.removeAttribute('aria-invalid');fields.password.removeAttribute('aria-describedby');}
  return !invalid;
}
fields.password.addEventListener('blur',()=>{
  if(fields.password.value){passwordValidated=true;validatePassword();}
});
fields.password.addEventListener('invalid',()=>{passwordValidated=true;validatePassword();});
fields.password.addEventListener('input',validatePassword);
const profileEditor=installProfile({api,message,onExpired:()=>{show('login');message('Your session expired. Sign in again.');}});
function show(next){
  profileEditor.reset();
  document.body.classList.remove('profile-page');
  $('profile-console').hidden=true;
  document.body.classList.remove('account-consent');
  if(widget!==null){window.turnstile.remove(widget);widget=null;}
  challengeToken='';mode=next;message('');
  const signup=mode==='signup',reset=mode==='reset',forgot=mode==='forgot',verify=mode==='verify';
  setCopy($('account-title'),{login:'Sign in',signup:'Sign up',reset:'Choose a new password',forgot:'Reset your password',verify:'Check your inbox'}[mode]);
  setCopy($('account-intro'),{login:'Your account for SwordLab products.',signup:'One account for all SwordLab products.',reset:'Choose a secure new password.',forgot:'Enter your account email to reset your password.',verify:''}[mode]);
  $('account-kicker').hidden=signup;
  setCopy($('account-privacy-copy'),signup?'Private by design. Your data stays yours.':'Private by design. Your reading records stay yours.');
  $('account-intro').hidden=verify;
  $('name-label').hidden=!signup;fields.name.required=signup;fields.name.disabled=!signup;
  $('invite-label').hidden=!needsInvitation();invite.required=needsInvitation();invite.disabled=!needsInvitation();
  if(!needsInvitation())invite.value='';
  if(needsInvitation())setCopy($('account-intro'),'Registration is by invitation only.');
  $('email-label').hidden=reset;fields.email.required=!reset;fields.email.disabled=reset;
  $('password-label').hidden=forgot;fields.password.required=!forgot;fields.password.disabled=forgot;
  fields.password.minLength=signup||reset?12:0;fields.password.autocomplete=signup||reset?'new-password':'current-password';
  fields.password.value='';passwordValidated=false;validatePassword();
  $('turnstile').hidden=!signup;form.hidden=verify;$('account-links').hidden=verify;$('signed-in').hidden=true;
  $('verification-panel').hidden=!verify;
  setCopy($('mode-prompt'),mode==='login'?'New to SwordLab?':signup?'Already have an account?':'');
  $('mode-prompt').hidden=!['login','signup'].includes(mode);
  setCopy($('mode-toggle'),mode==='login'?'Sign up':'Sign in');
  $('forgot').hidden=mode!=='login';
  setCopy(submit,{login:'Sign in',signup:'Create account',reset:'Set password',forgot:'Send reset email',verify:''}[mode]);
  syncSubmit();
  if(!config.accountAvailable)message('The account service is currently unavailable. Please try again later.');
  else if(signup&&!config.registrationAvailable)message('Registration is temporarily unavailable. Please try again later.');
  else if(signup)renderChallenge().catch(()=>{if(mode==='signup')message('Security check unavailable. Please try again.');});
}
function verify(email){
  verificationEmail=email;
  show('verify');
  const address=document.createElement('strong');
  address.textContent=email;
  setRichCopy($('verification-address'),'Check {0} for your verification link. It expires in one hour.',address);
}
function profile(user){
  if(installReturn){location.replace('/products/orna/download/');return;}
  if(activationReturn){location.replace('/products/orna/activate/'+(invitedHint?'?invited=1':''));return;}
  if(returnToOrna){
    // Only fixed, first-party destinations are allowed. A plan is an intent,
    // not authorization to create or pay a transaction.
    const billing=params.get('billing')==='subscription',plan=params.get('plan'),payment=params.get('payment');
    const query=/^txn_[A-Za-z0-9_]{1,96}$/.test(payment||'')?'?_ptxn='+encodeURIComponent(payment):['plus','pro'].includes(plan)?'?plan='+plan:'';
    location.replace(params.get('view')==='data'?'/console/orna/data/':params.get('view')==='devices'?'/console/orna/devices/':billing?'/console/orna/subscription/'+query:'/console/orna/');return;
  }
  if(!hasAuthorization&&!showProfile){location.replace('/console/');return;}
  document.body.classList.toggle('profile-page',!hasAuthorization);
  $('profile-console').hidden=hasAuthorization;
  $('profile-settings').hidden=hasAuthorization;
  document.querySelector('.account-identity').hidden=!hasAuthorization;
  document.body.classList.toggle('account-consent',hasAuthorization);
  $('account-kicker').hidden=false;
  setCopy($('account-privacy-copy'),'Private by design. Your reading records stay yours.');
  $('authorize-activation').hidden=true;$('authorize').hidden=false;
  message('');setCopy($('account-title'),hasAuthorization?'Your account':'Profile');$('account-intro').hidden=false;setCopy($('account-intro'),hasAuthorization?'Continue with SwordLab in Orna.':'Manage your personal information.');
  $('account-profile').textContent=user.name+' · '+user.email;
  if(!hasAuthorization)profileEditor.render(user);
  form.hidden=true;$('account-links').hidden=true;$('verification-panel').hidden=true;$('signed-in').hidden=false;$('authorize-panel').hidden=!hasAuthorization;
}
$('mode-toggle').onclick=()=>{if(!busy)show(mode==='login'?'signup':'login');};
$('forgot').onclick=()=>{if(!busy)show('forgot');};
$('verification-signin').onclick=()=>{if(!busy)show('login');};
$('resend').onclick=async()=>{
  if(busy||mode!=='verify'||!verificationEmail)return;
  busy=true;$('resend').disabled=true;message('');
  try{await api('/api/auth/send-verification-email',{email:verificationEmail,...activationIntent});message('Verification link requested. Check your inbox and spam folder.','success');}
  catch(error){message(error.status===429?'Too many attempts. Please try again later.':error.code==='email_unavailable'?'Email delivery is temporarily unavailable. Please try again later.':'Unable to resend the email. Please try again.');}
  finally{busy=false;$('resend').disabled=false;}
};
$('signout').onclick=async()=>{if(profileEditor.busy)return;try{await api('/api/auth/sign-out',{});show('login');}catch{message('Unable to sign out. Try again.');}};
$('authorize').onclick=async()=>{
  $('authorize').disabled=true;message('');
  try{
    const {redirect}=await api('/api/account/authorize',authorize);
    const destination=accountCallbackDestination(redirect,authorize,params.get('transport'));
    if(destination.startsWith('#')){
      // The extension consumes this one-time callback in the same normal tab.
      // Keep the button available if the user needs to retry.
      location.replace(destination);
      message('Return to Orna to complete sign-in.','success');
      $('authorize').disabled=false;
    }else location.assign(destination);
  }catch(error){
    if(error.code==='orna_activation_required'){
      $('authorize-activation').hidden=false;
      message('Activate Orna first, then return here to connect.');
      $('authorize').disabled=false;return;
    }
    const copy={
      invalid_request:'Invalid Orna sign-in request. Restart sign-in from the extension.',
      unapproved_extension:'This extension is not approved. Install Orna from the official website and try again.',
      sign_in_required:'Your session expired. Sign in again.',
      account_unavailable:'The account service is temporarily unavailable. Please try again.'
    };
    message(copy[error.code]||'Unable to connect Orna. Restart sign-in from the extension.');
    if(error.code==='sign_in_required') {show('login');message(copy.sign_in_required);}
    $('authorize').disabled=false;
  }
};
form.onsubmit=async event=>{
  event.preventDefault();if(busy||!available())return;
  passwordValidated=true;if(!validatePassword()){fields.password.focus();return;}
  busy=true;syncSubmit();message('');
  const email=fields.email.value.trim(),password=fields.password.value;
  try{
    if(mode==='signup'){
      const token=challengeToken;
      if(!token){message('Complete the security check first.');return;}
      challengeToken='';
      await api('/api/auth/sign-up/email',{name:fields.name.value.trim(),email,password,turnstileToken:token,...activationIntent,...(needsInvitation()?{inviteCode:invite.value.trim().toUpperCase()}: {})});
      verify(email);
    }else if(mode==='forgot'){
      await api('/api/auth/request-password-reset',{email});
      show('login');message('If your account is eligible, an email is on its way.','success');
    }else if(mode==='reset'){
      await api('/api/auth/reset-password',{newPassword:password,token:resetToken});
      show('login');message('Password updated. Sign in with your new password.','success');
    }else{
      await api('/api/auth/sign-in/email',{email,password});
      const session=await api('/api/auth/get-session');
      if(!session?.user?.emailVerified)throw new Error('Unverified');
      profile(session.user);
    }
  }catch(error){
    if(mode==='login'&&error.code==='EMAIL_NOT_VERIFIED'){verify(email);return;}
    if(mode==='signup'&&error.code==='email_unavailable'){verify(email);message('Email delivery is temporarily unavailable. Use Resend to request a new link.');return;}
    message(error.code==='invitation_required'?'Enter a valid, unused invitation code.':error.code==='verification_expired'?'Security check expired. Wait for it to refresh, then try again.':error.code==='verification_failed'?'Security check could not be verified. Please try again after it refreshes.':error.code==='verification_configuration_error'||error.code==='verification_unavailable'?'Security verification is temporarily unavailable. Please try again later.':error.status===429?'Too many attempts. Please try again later.':error.status===503?'The account service is currently unavailable. Please try again later.':mode==='login'?'Unable to sign in. Check your credentials and verify your email.':'Unable to complete the request. Please try again.');
    if(widget!==null){challengeToken='';window.turnstile.reset(widget);}
  }finally{busy=false;syncSubmit();}
};
(async()=>{
  const initial=params.get('mode')==='signup'?'signup':'login';
  try{
    config=await api('/api/account/config');
    if(!config.accountAvailable){show(initial);return;}
    if(resetToken){history.replaceState(null,'','/account/');show('reset');return;}
    const session=await api('/api/auth/get-session');
    if(session?.user?.emailVerified)profile(session.user);
    else{show(initial);if(params.has('error'))message('This account link is invalid or expired. Sign in to request a new verification email.');else if(params.get('verified')==='1')message('Email verified. You can now sign in.','success');}
  }catch{config={};show(initial);}
})();
