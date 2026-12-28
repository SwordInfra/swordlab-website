// Paddle Retain uses the same Live client-side token as Billing. The
// authenticated customer identity is always supplied by our own server.
const endpoint='/api/products/orna/retain/v1/initialize';
let optionsPromise=null,sdkPromise=null,retainPromise=null;
const transactionQuery=()=>[...new URLSearchParams(location.search).keys()].some(key=>key.toLowerCase()==='_ptxn');
export function getRetainInitialization(){
  if(transactionQuery())return Promise.resolve(null);
  if(!optionsPromise)optionsPromise=(async()=>{
    const response=await (globalThis.ornaRead??fetch)(endpoint,{credentials:'same-origin',cache:'no-store'});
    if(response.status===401)return null;
    if(!response.ok)throw Error('Retain unavailable');
    const {initialize}=await response.json();
    if(initialize===null)return null;
    if(!/^live_[A-Za-z0-9_-]+$/.test(initialize?.token||'')||!/^ctm_[A-Za-z0-9_]{1,96}$/.test(initialize?.pwCustomer?.id||''))throw Error('Invalid Retain identity');
    return {token:initialize.token,pwCustomer:{id:initialize.pwCustomer.id}};
  })().catch(error=>{optionsPromise=null;throw error;});
  return optionsPromise;
}
export function loadPaddleSdk(){
  if(typeof window.Paddle?.Initialize==='function')return Promise.resolve(window.Paddle);
  if(!sdkPromise)sdkPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='https://cdn.paddle.com/paddle/v2/paddle.js';
    script.referrerPolicy='no-referrer';
    const fail=()=>{script.remove();reject(Error('Paddle.js unavailable'));};
    script.onload=()=>typeof window.Paddle?.Initialize==='function'?resolve(window.Paddle):fail();
    script.onerror=fail;
    document.head.append(script);
  }).catch(error=>{sdkPromise=null;throw error;});
  return sdkPromise;
}
// One SDK instance survives sidebar navigation. A Retain-first visit must
// still receive checkout events when the subscription panel is opened later.
let identity,checkoutEvent;
export function initializePaddle(paddle,init,callback){
  const next=init.token+':'+(init.pwCustomer?.id||'');
  if(!identity){
    paddle.Initialize({token:init.token,...(init.pwCustomer?{pwCustomer:{id:init.pwCustomer.id}}:{}),
      eventCallback:event=>checkoutEvent?.(event)});
  }else if(identity!==next){
    if(identity!==init.token+':'||!init.pwCustomer||typeof paddle.Update!=='function'){
      const error=Error('identity changed');error.code='checkout_identity_changed';throw error;
    }
    paddle.Update({pwCustomer:{id:init.pwCustomer.id}});
  }
  identity=next;
  if(callback)checkoutEvent=callback;
  return paddle;
}
export function initializeAuthenticatedRetain(){
  if(transactionQuery())return Promise.resolve();
  if(!retainPromise)retainPromise=(async()=>{
    const initialize=await getRetainInitialization();
    if(!initialize||transactionQuery())return;
    const paddle=await loadPaddleSdk();
    if(transactionQuery())return;
    // Official authenticated-page configuration.
    initializePaddle(paddle,initialize);
  })().catch(()=>{retainPromise=null;}); // Retain must not interrupt settings.
  return retainPromise;
}
