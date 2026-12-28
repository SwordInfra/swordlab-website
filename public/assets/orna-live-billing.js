import {setCopy} from './site-copy.mjs';
import {getRetainInitialization,loadPaddleSdk} from './orna-retain.js';

const $=id=>document.getElementById('billing-'+id);
const root='/api/products/orna/billing/v1/';
const checkoutEnabled=document.querySelector('[data-live-billing]')?.dataset.checkoutEnabled==='true';
const plans=['plus','pro'];
const planName=plan=>({free:'Free',plus:'Plus',pro:'Pro'}[plan]||'Free');
const params=new URLSearchParams(location.search),requested=params.get('plan');
const payment=params.getAll('_ptxn');
let paymentLink=payment.length===1&&/^txn_[A-Za-z0-9_]{1,96}$/.test(payment[0])?payment[0]:null;
const preferredPlan=plans.includes(requested)?requested:null;
const signIn='/account/?product=orna&billing=subscription'+(paymentLink?'&payment='+encodeURIComponent(paymentLink):preferredPlan?'&plan='+preferredPlan:'');
// Paddle.js may interpret _ptxn in the page URL. Never allow a URL to open
// an unverified transaction; only a transaction returned to this session
// by our authenticated API may be passed to Checkout.open.
history.replaceState(null,'',location.pathname);
let view=null,checkout=null,accountId=null,busy=false,checkoutOpen=false,processing=false,confirmAction=null,sdkIdentity=null,sdkInit=null,checkoutMode=null,retainInit=null;
const dialog=$('confirmation'),planDialog=$('plan-dialog'),choices=[...planDialog.querySelectorAll('input[name=target_plan]')],actions=[...document.querySelectorAll('[data-live-billing] button')];
const copy=(id,source,...args)=>setCopy($(id),source,...args);
const visible=(id,value)=>{$(id).hidden=!value;};
const date=value=>new Intl.DateTimeFormat(document.documentElement.lang||'en',{dateStyle:'medium'}).format(value);
const money=value=>new Intl.NumberFormat(document.documentElement.lang||'en',{style:'currency',currency:'USD',currencyDisplay:'code'}).format(value/100);
let recheckRequired=false;
function message(source='',tone='',...args){copy('message',source,...args);$('message').dataset.tone=tone;}
function showRecheck(){visible('sync',recheckRequired&&checkoutEnabled&&!!checkout?.initialize?.pwCustomer?.id);}
function syncDisabled(){for(const b of actions)b.disabled=busy||checkoutOpen||processing;$('confirm').disabled=busy;$('back').disabled=busy;$('plan-next').disabled=busy||checkoutOpen||processing||!choices.some(c=>c.checked&&!c.disabled);}
function failure(error){
  if(error?.code==='orna_activation_required'){const query=new URLSearchParams({continue:'subscription'});if(paymentLink)query.set('_ptxn',paymentLink);else if(preferredPlan)query.set('plan',preferredPlan);location.replace('/products/orna/activate/?'+query);return;}
  if(error?.status===401||error?.code==='session_changed'){location.replace(signIn);return;}
  const messages={
    live_payment_link_unavailable:'This payment link is unavailable for your account. Manage billing or contact support.',
    live_recovery_too_early:'Please wait two minutes before recovering this checkout.',
    live_checkout_unresolved:'We could not verify the previous checkout. Do not pay again. Recover it or contact support.',
    live_mutation_pending:'A previous subscription change is still being verified. Refresh the status before trying again.',
    live_quote_changed:'The price or subscription has changed. Please review a new quote.',
    live_existing_subscription:'You already have a subscription. Refresh the subscription status.',
    live_existing_checkout:'Finish or cancel your previous checkout before choosing another plan.',
    checkout_sdk_unavailable:'Checkout could not load. Please try again.',
    checkout_identity_changed:'Your billing identity changed. Refresh this page before opening checkout again.',
    live_resume_unavailable:'This subscription cannot be resumed right now. Refresh the status or contact support.',
    live_resume_unresolved:'Renewal status is still being verified. Refresh the status before trying again.',
    live_cancel_unavailable:'This subscription cannot be canceled right now. Use Manage billing or try again later.',
    live_change_unavailable:'This plan change is not available right now.',
  };
  if(['live_mutation_pending','live_cancel_unresolved','live_resume_unresolved','live_change_unresolved','live_existing_subscription','live_management_unavailable','live_quote_changed','live_resume_unavailable','live_cancel_unavailable','live_change_unavailable'].includes(error?.code)||error?.status>=500){recheckRequired=true;showRecheck();}
  message(messages[error?.code]||'Unable to complete the request. Please refresh the status or try again.','error');
}
async function request(path,body,initial){
  const response=await (initial??fetch(path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}));
  let data;try{data=await response.json();}catch{data=null;}
  if(!response.ok||!data||typeof data!=='object'){const error=Error('billing_request_failed');error.status=response.status;error.code=data?.error;throw error;}
  return data;
}
const api=(path,body)=>request(root+path,body);
async function session(){
  const result=await request('/api/auth/get-session',undefined,accountId?undefined:window.ornaInitialSession?.()).catch(error=>{if(error.status===200){location.replace(signIn);return null;}throw error;});
  if(!result?.user?.emailVerified||!result.user.id){location.replace(signIn);return null;}
  if(accountId&&accountId!==result.user.id){const e=Error('session changed');e.code='session_changed';throw e;}
  accountId=result.user.id;return result.user;
}
async function refresh(){
  if(!await session())return false;
  // Fetch existing-customer Retain identity independently of checkout.
  // Let billing own initialization so one SDK instance handles all events.
  if(!retainInit&&!checkoutOpen&&!paymentLink&&!payment.length)retainInit=getRetainInitialization()
    .then(options=>options?initializeSdk(options):null)
    .catch(()=>{retainInit=null;});

  const [nextView,nextCheckout]=await Promise.all([api('trial'),checkoutEnabled?api('checkout'):Promise.resolve({ready:true,checkout:null})]);
  if(!nextCheckout.ready||!['free','plus','pro'].includes(nextView.effective_plan)||!nextView.entitlements?.limits)throw Error('billing_unavailable');
  view=nextView;checkout=nextCheckout;
  render();
  // Retain needs the verified bound customer on the subscription page,
  // not a client-supplied email, URL or account ID. A provider load failure
  // must not prevent read-only account and subscription management.
  if(checkout.initialize?.pwCustomer?.id&&!checkoutOpen&&!paymentLink)void initializeSdk(checkout.initialize).catch(()=>{});
  return true;
}
function availableTargets(){
  const sub=view?.subscription,pending=checkout?.checkout&&['creating','awaiting_payment'].includes(checkout.checkout.status),linked=!!checkout?.initialize?.pwCustomer?.id;
  if(!checkoutEnabled||pending)return [];
  if(sub?.active)return linked&&!sub.cancel_at_period_end?['free',...(sub.pending_plan==='plus'?[]:sub.plan==='pro'?['plus']:['pro'])]:[];
  if((!sub||checkout?.can_resubscribe===true)&&(!linked||checkout?.can_resubscribe===true))return plans;
  return [];
}
function render(){
  const sub=view.subscription,pending=checkout.checkout&&['creating','awaiting_payment'].includes(checkout.checkout.status)?checkout.checkout:null;
  const active=sub?.active,linked=!!checkout.initialize?.pwCustomer?.id,trial=view.source==='trial',grant=view.source==='admin_grant';
  visible('details',true);visible('retry',false);
  $('identity').dataset.plan=view.effective_plan;
  copy('plan','Orna {0}',planName(view.effective_plan));
  copy('price',active?'{0} / month':'{0}',active?money(sub.plan==='pro'?1000:500):money(0));
  copy('period-label',active?(sub.cancel_at_period_end?(grant?'Paid access ends':'Access ends'):sub.pending_plan?'Plan changes on':'Next renewal'):trial?'Trial ends':grant?'Access ends':'Validity');
  const period=active?(sub.cancel_at_period_end?sub.period_end_at:sub.pending_effective_at||sub.period_end_at):trial?view.trial.ends_at:grant?view.admin_grant.ends_at:null;
  if(period!=null)copy('period','{0}',date(period));else copy('period','No expiry');
  visible('trial-note',trial);
  const status=trial?'Trial active':grant?'Complimentary access':active?(sub.cancel_at_period_end||sub.pending_plan?'Change scheduled':'Active'):sub?.status==='past_due'?'Payment overdue':'';
  copy('status',status);visible('status',!!status);$('status').dataset.tone=trial||grant?'neutral':active?(sub.cancel_at_period_end||sub.pending_plan?'scheduled':'active'):sub?.status==='past_due'?'scheduled':'neutral';
  let accessNote='';
  if(grant&&active){copy('access-note','Complimentary {0} access ends {1}. Your paid {2} subscription is billed separately.',planName(view.effective_plan),date(view.admin_grant.ends_at),planName(sub.plan));accessNote='grant';}
  else if(!active&&!trial&&!grant&&sub?.status==='past_due'){copy('access-note','Update your payment method.');accessNote='overdue';}
  visible('access-note',!!accessNote);
  visible('scheduled-note',!!(active&&(sub.cancel_at_period_end||sub.pending_plan)));
  if(active&&sub.cancel_at_period_end){
    const otherAccess=(view.admin_grant?.ends_at||0)>sub.period_end_at||(view.trial?.ends_at||0)>sub.period_end_at;
    copy('scheduled-note',otherAccess?'Your subscription will not renew.':'Switches to Free when the paid period ends.');
  }
  else if(active&&sub.pending_plan)copy('scheduled-note','Switches to Plus when the paid period ends.');
  visible('change',availableTargets().length>0);
  visible('keep',checkoutEnabled&&linked&&active&&!!sub.pending_plan&&!sub.cancel_at_period_end&&!pending);
  visible('resume-subscription',checkoutEnabled&&linked&&active&&sub.cancel_at_period_end&&!pending);
  visible('pending',!!pending);
  if(pending){
    copy('pending-status',pending.status==='creating'?'Verifying order':'Awaiting payment');
    copy('pending-copy',pending.status==='creating'?'A previous checkout needs verification.':'A checkout for Orna {0} is pending.',planName(pending.plan));
    visible('resume',pending.status==='awaiting_payment');
    visible('recover',true);copy('recover',pending.status==='creating'?'Recover checkout':'Refresh status');
    visible('abandon',pending.status==='awaiting_payment');
  }
  visible('manage',checkoutEnabled&&linked&&!pending);
  visible('payment-note',!!((trial||grant)&&sub?.status==='past_due'));
  if(sub?.status==='past_due')recheckRequired=true;
  showRecheck();syncDisabled();
}
function renderChoice(){
  const selected=choices.find(c=>c.checked&&!c.disabled)?.value,sub=view?.subscription;
  visible('choice-note',!!selected);
  if(!selected)copy('choice-note','');
  else if(!sub?.active)copy('choice-note','Your new subscription begins after payment is verified.');
  else if(selected==='free')copy('choice-note','Your paid access continues until {0}. Your subscription will not renew.',date(sub.period_end_at));
  else if(selected==='plus')copy('choice-note','Your Pro access continues until {0}. No charge today.',date(sub.period_end_at));
  else copy('choice-note','Review the exact upgrade charge before confirming.');
  syncDisabled();
}
function choosePlan(){
  if(busy||checkoutOpen||processing||planDialog.open||dialog.open)return;
  const targets=availableTargets();if(!targets.length)return;
  const sub=view.subscription,current=sub?.active?sub.plan:view.effective_plan;
  const initial=targets.includes(preferredPlan)?preferredPlan:targets.length===1?targets[0]:null;
  for(const c of choices){
    c.disabled=!targets.includes(c.value);c.checked=c.value===initial;
    const currentPlan=c.value===current;
    const freeRestricted=c.value==='free'&&!sub?.active&&view.effective_plan!=='free';
    copy(c.value+'-current',freeRestricted?(view.source==='admin_grant'?'Complimentary access is managed by the administrator.':'The trial ends automatically.'):sub?.active||view.effective_plan==='free'?'Current plan':'Current access');
    visible(c.value+'-current',currentPlan||freeRestricted);
  }
  renderChoice();planDialog.showModal();
}
for(const c of choices)c.addEventListener('change',renderChoice);
$('plan-back').onclick=()=>planDialog.close();
$('change').onclick=choosePlan;
$('plan-next').onclick=()=>{
  const target=choices.find(c=>c.checked&&!c.disabled)?.value;
  if(!target||!availableTargets().includes(target)||busy||checkoutOpen||processing)return;
  planDialog.close();
  if(!view.subscription?.active){void run(async()=>openCheckout(await api('checkout',{plan:target})));return;}
  if(target==='free'){cancelToFree();return;}
  void quoteChange(target);
};
async function run(fn,{refreshAfter=true}={}){
  if(busy||checkoutOpen||processing)return;
  busy=true;syncDisabled();message();
  try{if(!await session())return;await fn();}
  catch(error){failure(error);}
  finally{
    if(refreshAfter&&!checkoutOpen&&!processing){try{await refresh();}catch(error){failure(error);visible('details',false);visible('retry',true);}}
    busy=false;syncDisabled();
  }
}
function ask(title,description,args,fn){
  if(busy||checkoutOpen||processing||dialog.open)return;
  copy('confirm-title',title);copy('confirm-copy',description,...args);confirmAction=fn;dialog.showModal();
}
dialog.addEventListener('close',()=>{confirmAction=null;});
dialog.addEventListener('cancel',()=>{confirmAction=null;});
$('back').onclick=()=>dialog.close();
$('confirm').onclick=()=>{const fn=confirmAction;dialog.close();if(fn)void run(fn);};
async function loadSdk(){
  try{
    const paddle=await loadPaddleSdk();
    if(typeof paddle.Checkout?.open!=='function')throw Error('missing Checkout SDK');
    return paddle;
  }catch(error){const e=Error(error.message);e.code='checkout_sdk_unavailable';throw e;}
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function verifyPayment(){
  const mode=checkoutMode;checkoutMode=null;
  checkoutOpen=false;processing=true;syncDisabled();message('Payment submitted. Verifying your subscription…');
  try{
    // Never accept a client event as entitlement proof. Ask our server to
    // independently recover the pending transaction and poll its paid state.
    if(mode==='subscription'){
      await api('subscription/sync',{});
      if(await refresh())message('Subscription status refreshed.');
      return;
    }
    try{await api('checkout/recover',{});}catch(error){if(error.status===401)throw error;}
    for(let attempt=0;attempt<8;attempt++){
      if(!await refresh())return;
      if(checkout.checkout?.status==='linked'&&view.source==='subscription'&&view.subscription?.active){message('Subscription active.');return;}
      if(attempt<7)await delay(2000);
    }
    recheckRequired=true;showRecheck();message('Payment verification is still pending. Refresh the status before paying again.');
  }catch(error){failure(error);}
  finally{processing=false;syncDisabled();}
}
function checkoutEvent(event){
  if(event?.name==='checkout.completed'&&checkoutOpen){void verifyPayment();}
  else if(event?.name==='checkout.closed'&&checkoutOpen){checkoutOpen=false;syncDisabled();void run(async()=>{});}
  else if(event?.name==='checkout.error'&&checkoutOpen){checkoutOpen=false;syncDisabled();message('Checkout could not load. Please try again.','error');}
}
async function initializeSdk(init){
  if(!/^live_[A-Za-z0-9_-]+$/.test(init?.token||'')||(init.pwCustomer&&!/^ctm_[A-Za-z0-9_]{1,96}$/.test(init.pwCustomer.id||'')))throw Error('invalid checkout');
  const identity=init.token+':'+(init.pwCustomer?.id||'');
  // Serialize SDK initialization and permit only the same verified session
  // to transition from an unbound customer to its bound Paddle identity.
  if(sdkInit)await sdkInit;
  const task=(async()=>{
    const paddle=await loadSdk();
    if(!sdkIdentity){
      // Live is the SDK default; never call Environment.set('sandbox').
      paddle.Initialize({token:init.token,...(init.pwCustomer?{pwCustomer:{id:init.pwCustomer.id}}:{}),eventCallback:checkoutEvent});
      sdkIdentity=identity;
    }else if(sdkIdentity!==identity){
      if(sdkIdentity===init.token+':'&&init.pwCustomer&&typeof paddle.Update==='function'){
        paddle.Update({pwCustomer:{id:init.pwCustomer.id}});sdkIdentity=identity;
      }else{const e=Error('identity changed');e.code='checkout_identity_changed';throw e;}
    }
    return paddle;
  })();
  sdkInit=task;
  try{return await task;}finally{if(sdkInit===task)sdkInit=null;}
}
async function openCheckout(result){
  if(!checkoutEnabled)throw Error('checkout_disabled');
  if(result.result==='processing'){await verifyPayment();return;}
  if(result.result==='canceled'){message('The previous checkout was canceled. Choose a plan to continue.');return;}
  if(!/^txn_[A-Za-z0-9_]{1,96}$/.test(result.transaction_id||''))throw Error('invalid checkout');
  const paddle=await initializeSdk(result.initialize);
  checkoutMode=result.mode==='subscription'?'subscription':'checkout';checkoutOpen=true;syncDisabled();
  try{paddle.Checkout.open({transactionId:result.transaction_id,settings:{displayMode:'overlay',variant:'one-page',allowLogout:false,theme:document.documentElement.dataset.theme==='dark'?'dark':'light'}});}
  catch(error){checkoutOpen=false;syncDisabled();throw error;}
}
$('resume').onclick=()=>void run(async()=>openCheckout(await api('checkout',{plan:checkout.checkout.plan})));
$('recover').onclick=()=>void run(async()=>{const result=await api('checkout/recover',{});if(result.result==='recovered'){message('Checkout recovered. Resume it to continue.');return;}await openCheckout(result);});
$('abandon').onclick=()=>ask('Cancel unpaid checkout','Cancel this unpaid checkout? No paid subscription will be canceled.',[],async()=>{await api('checkout/abandon',{confirm:true});message('Unpaid checkout canceled.');});
$('sync').onclick=()=>void run(async()=>{await api('subscription/sync',{});recheckRequired=false;showRecheck();message('Subscription status refreshed.');});
function cancelToFree(){ask('Switch to Free','Your paid access continues until {0}. Your subscription will not renew.',[date(view.subscription.period_end_at)],async()=>{await api('subscription/cancel',{confirm:true});message('Cancellation scheduled.');});}
$('resume-subscription').onclick=()=>ask('Resume subscription','Restore automatic renewal on {0}. No charge today.',[date(view.subscription.period_end_at)],async()=>{await api('subscription/resume',{confirm:true});message('Automatic renewal restored.');});
$('portal').onclick=()=>void run(async()=>{const {url}=await api('subscription/portal',{});const target=new URL(url);if(target.origin!=='https://customer-portal.paddle.com'||target.username||target.password||!target.searchParams.get('token'))throw Error('invalid portal');try{sessionStorage.setItem('orna-billing-portal-return',accountId);}catch{}location.assign(target.href);},{refreshAfter:false});
$('keep').onclick=()=>void quoteChange('pro');
async function quoteChange(to){
  let quote;
  await run(async()=>{
    const candidate=await api('subscription/preview',{to});
    if(!plans.includes(candidate.to)||candidate.to!==to||candidate.currency!=='USD'||!Number.isSafeInteger(candidate.amount_cents)||candidate.amount_cents<0||!['charge','none'].includes(candidate.action)||(candidate.action==='none'&&candidate.amount_cents!==0)||(to==='plus'&&!Number.isSafeInteger(candidate.effective_at)))throw Error('invalid quote');
    quote=candidate;
  },{refreshAfter:false});
  if(!quote)return;
  // Exact quote is sent back unchanged. Server re-previews before applying.
  const description=quote.to==='plus'?'Your Pro access continues until {0}. No charge today.':quote.action==='none'?'Keep Pro. No additional charge.':'You will be charged {0} today, then renew at the Pro price.';
  ask('Confirm plan change',description,[quote.to==='plus'?date(quote.effective_at):money(quote.amount_cents)],async()=>{await api('subscription/change',{quote,confirm:true});message('Plan change confirmed.');});
}
async function load(){if(busy)return;busy=true;syncDisabled();message('Loading subscription…');try{
    if(await refresh()){
      message();
      let fromPortal=false;
      try{fromPortal=sessionStorage.getItem('orna-billing-portal-return')===accountId;sessionStorage.removeItem('orna-billing-portal-return');}catch{}
      if(fromPortal&&checkoutEnabled&&checkout.initialize?.pwCustomer?.id){
        try{await api('subscription/sync',{});await refresh();}catch(error){failure(error);}
      }
      if(checkoutEnabled&&paymentLink){
        const transaction_id=paymentLink;paymentLink=null;
        try{await openCheckout(await api('checkout/link',{transaction_id}));}catch(error){failure(error);}
      }else if(checkoutEnabled&&payment.length&&paymentLink===null)message('This payment link is unavailable for your account. Manage billing or contact support.','error');
    }
  }catch(error){visible('details',false);visible('retry',true);failure(error);}finally{busy=false;syncDisabled();}}
$('retry').onclick=load;
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
await load();
