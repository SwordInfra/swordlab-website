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
// Keep the invitation secret only in this tab's JS memory; never persist it.
const fragment=new URLSearchParams(location.hash.slice(1));
let waitlistToken=fragment.get('waitlist')||params.get('waitlist')||'',invitedEmail='';
const invitationRequested=fragment.has('waitlist')||params.has('waitlist');
if(invitationRequested){
  const clean=new URL(location.href);clean.searchParams.delete('waitlist');clean.hash='';
  history.replaceState(null,'',clean.pathname+clean.search);
}
// Opening another email link in an existing /account/ tab can be a
// same-document fragment navigation. Reload only for a new waitlist link,
// never for the Orna extension authorization callback fragment.
window.addEventListener('hashchange',()=>{
  if(new URLSearchParams(location.hash.slice(1)).has('waitlist'))location.reload();
});
const waitlistMode=()=>config.registrationMode==='waitlist';
const challengeMode=()=>mode==='signup'||mode==='waitlist';
const registrationEntry=()=>waitlistMode()&&!invitedEmail?'waitlist':'signup';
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
  if(!challengeMode()||!config.registrationAvailable)return;
  if(!challengeLoading)challengeLoading=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload=resolve;script.onerror=reject;document.head.append(script);
  });
  await challengeLoading;
  if(challengeMode()&&widget===null)widget=window.turnstile.render('#turnstile',{
    sitekey:config.turnstileSiteKey,
    'refresh-expired':'auto',
    callback:token=>{if(challengeMode()){challengeToken=token;syncSubmit();}},
    'expired-callback':()=>{challengeToken='';syncSubmit();},
    'error-callback':()=>{challengeToken='';syncSubmit();if(challengeMode())message('Security check failed. Please refresh the page and try again.');}
  });
}
function available(){return config.accountAvailable===true&&(!challengeMode()||config.registrationAvailable);}
function syncSubmit(){submit.disabled=busy||!available()||(challengeMode()&&!challengeToken)||(needsInvitation()&&!/^[A-Z2-9]{24}$/.test(invite.value.trim().toUpperCase()));}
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
  const signup=mode==='signup',reset=mode==='reset',forgot=mode==='forgot',verify=mode==='verify',joining=mode==='waitlist',joined=mode==='waitlisted',done=verify||joined;
  setCopy($('account-title'),{login:'Sign in',signup:'Sign up',reset:'Choose a new password',forgot:'Reset your password',verify:'Check your inbox',waitlist:'Join the waitlist',waitlisted:'You’re on the waitlist'}[mode]);
  setCopy($('account-intro'),{login:'Your account for SwordLab products.',signup:'One account for all SwordLab products.',reset:'Choose a secure new password.',forgot:'Enter your account email to reset your password.',verify:'',waitlist:'Orna is in Early Access. Leave your email and we’ll invite you when access is available.',waitlisted:'We’ll send you an invitation when access is available.'}[mode]);
  $('account-intro').hidden=verify;
  setCopy($('account-kicker'),joining||joined||(signup&&waitlistMode())?'ORNA · EARLY ACCESS':'ONE ACCOUNT · SWORDLAB');
  $('name-label').hidden=!signup;fields.name.required=signup;fields.name.disabled=!signup;
  $('invite-label').hidden=!needsInvitation();invite.required=needsInvitation();invite.disabled=!needsInvitation();
  if(!needsInvitation())invite.value='';
  if(needsInvitation())setCopy($('account-intro'),'Registration is by invitation only.');
  if(signup&&waitlistMode())setCopy($('account-intro'),'Your Early Access invitation is ready. Create your SwordLab account.');
  $('email-label').hidden=reset||done;fields.email.required=!reset&&!done;fields.email.disabled=reset||done;
  fields.email.readOnly=signup&&waitlistMode()&&!!invitedEmail;
  if(fields.email.readOnly)fields.email.value=invitedEmail;
  $('password-label').hidden=forgot||joining||done;fields.password.required=!forgot&&!joining&&!done;fields.password.disabled=forgot||joining||done;
  fields.password.minLength=signup||reset?12:0;fields.password.autocomplete=signup||reset?'new-password':'current-password';
  fields.password.value='';passwordValidated=false;validatePassword();
  $('turnstile').hidden=!challengeMode();form.hidden=done;$('account-links').hidden=verify;$('signed-in').hidden=true;
  $('verification-panel').hidden=!verify;
  setCopy($('mode-prompt'),mode==='login'?'New to SwordLab?':signup||joining||joined?'Already have an account?':'');
  $('mode-prompt').hidden=!['login','signup','waitlist','waitlisted'].includes(mode);
  setCopy($('mode-toggle'),mode==='login'?(waitlistMode()&&!invitedEmail?'Join the waitlist':'Sign up'):'Sign in');
  $('forgot').hidden=mode!=='login';
  setCopy(submit,{login:'Sign in',signup:'Create account',reset:'Set password',forgot:'Send reset email',verify:'',waitlist:'Join the waitlist',waitlisted:''}[mode]);
  syncSubmit();
  if(!config.accountAvailable)message('The account service is currently unavailable. Please try again later.');
  else if(challengeMode()&&!config.registrationAvailable)message('Registration is temporarily unavailable. Please try again later.');
  else if(challengeMode())renderChallenge().catch(()=>{if(challengeMode())message('Security check unavailable. Please try again.');});
}
function verify(email){
  verificationEmail=email;
  show('verify');
  const address=document.createElement('strong');
  address.textContent=email;
  setRichCopy($('verification-address'),'Check {0} for your verification link. It expires in one hour.',address);
}
function profile(user){
  waitlistToken='';invitedEmail='';
  if(returnToOrna){
    // Only fixed, first-party destinations are allowed. A plan is an intent,
    // not authorization to create or pay a transaction.
    const billing=params.get('billing')==='subscription',plan=params.get('plan'),payment=params.get('payment');
    const query=/^txn_[A-Za-z0-9_]{1,96}$/.test(payment||'')?'?_ptxn='+encodeURIComponent(payment):['plus','pro'].includes(plan)?'?plan='+plan:'';
    location.replace(params.get('view')==='devices'?'/console/orna/devices/':billing?'/console/orna/subscription/'+query:'/console/orna/');return;
  }
  if(!hasAuthorization&&!showProfile){location.replace('/console/');return;}
  document.body.classList.toggle('profile-page',!hasAuthorization);
  $('profile-console').hidden=hasAuthorization;
  $('profile-settings').hidden=hasAuthorization;
  document.querySelector('.account-identity').hidden=!hasAuthorization;
  document.body.classList.toggle('account-consent',hasAuthorization);
  message('');setCopy($('account-title'),hasAuthorization?'Your account':'Profile');$('account-intro').hidden=false;setCopy($('account-intro'),hasAuthorization?'Continue with SwordLab in Orna.':'Manage your personal information.');
  $('account-profile').textContent=user.name+' · '+user.email;
  if(!hasAuthorization)profileEditor.render(user);
  form.hidden=true;$('account-links').hidden=true;$('verification-panel').hidden=true;$('signed-in').hidden=false;$('authorize-panel').hidden=!hasAuthorization;
}
$('mode-toggle').onclick=()=>{if(!busy)show(mode==='login'?registrationEntry():'login');};
$('forgot').onclick=()=>{if(!busy)show('forgot');};
$('verification-signin').onclick=()=>{if(!busy)show('login');};
$('resend').onclick=async()=>{
  if(busy||mode!=='verify'||!verificationEmail)return;
  busy=true;$('resend').disabled=true;message('');
  try{await api('/api/auth/send-verification-email',{email:verificationEmail});message('Verification link requested. Check your inbox and spam folder.','success');}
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
      await api('/api/auth/sign-up/email',{name:fields.name.value.trim(),email,password,turnstileToken:token,...(needsInvitation()?{inviteCode:invite.value.trim().toUpperCase()}: {}),...(waitlistMode()?{waitlistToken}: {})});
      waitlistToken='';invitedEmail='';
      verify(email);
    }else if(mode==='waitlist'){
      const token=challengeToken;
      if(!token){message('Complete the security check first.');return;}
      challengeToken='';
      await api('/api/account/waitlist',{email,turnstileToken:token});
      show('waitlisted');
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
    if(mode==='signup'&&error.code==='email_unavailable'){waitlistToken='';invitedEmail='';verify(email);message('Email delivery is temporarily unavailable. Use Resend to request a new link.');return;}
    if(mode==='signup'&&error.code==='waitlist_required'){
      waitlistToken='';invitedEmail='';show('waitlist');message('This invitation is invalid or expired. Please contact SwordLab for a new invitation.');return;
    }
    message(error.code==='invitation_required'?'Enter a valid, unused invitation code.':error.code==='verification_expired'?'Security check expired. Wait for it to refresh, then try again.':error.code==='verification_failed'?'Security check could not be verified. Please try again after it refreshes.':error.code==='verification_configuration_error'||error.code==='verification_unavailable'?'Security verification is temporarily unavailable. Please try again later.':error.status===429?'Too many attempts. Please try again later.':error.status===503?'The account service is currently unavailable. Please try again later.':mode==='login'?'Unable to sign in. Check your credentials and verify your email.':'Unable to complete the request. Please try again.');
    if(widget!==null){challengeToken='';window.turnstile.reset(widget);}
  }finally{busy=false;syncSubmit();}
};
(async()=>{
  const initial=()=>params.get('mode')==='signup'||params.get('mode')==='waitlist'?registrationEntry():'login';
  try{
    config=await api('/api/account/config');
    if(!config.accountAvailable){show(initial());return;}
    if(resetToken){history.replaceState(null,'','/account/');show('reset');return;}
    const session=await api('/api/auth/get-session');
    if(session?.user?.emailVerified)profile(session.user);
    else{
      if(invitationRequested&&waitlistMode()){
        try{
          const result=await api('/api/account/waitlist/invitation',{token:waitlistToken});
          if(typeof result.email!=='string'||!result.email)throw Error('invalid_invitation');
          invitedEmail=result.email;show('signup');return;
        }catch(error){
          waitlistToken='';invitedEmail='';show('waitlist');
          message(error.status===403?'This invitation is invalid or expired. Please contact SwordLab for a new invitation.':'Unable to check your invitation. Open the email link and try again.');return;
        }
      }
      show(initial());if(params.has('error'))message('This account link is invalid or expired. Sign in to request a new verification email.');else if(params.get('verified')==='1')message('Email verified. You can now sign in.','success');}
  }catch{config={};show(initial());}
})();
