// The public marketing page initializes Retain without customer data.
// Never load Paddle.js on a transaction-bearing URL; payment links belong
// exclusively to the authenticated subscription console.
const script=document.getElementById('orna-retain-verification');
const token=script?.dataset.clientToken;
const clean=()=>location.pathname==='/products/orna/'&&location.search===''&&location.hash==='';
if(typeof token==='string'&&/^live_[A-Za-z0-9_-]+$/.test(token)&&clean()&&!window.Paddle){
  const sdk=document.createElement('script');
  sdk.src='https://cdn.paddle.com/paddle/v2/paddle.js';
  sdk.referrerPolicy='no-referrer';
  sdk.onload=()=>{
    if(clean()&&typeof window.Paddle?.Initialize==='function'){
      try{window.Paddle.Initialize({token});}catch{/* Marketing content remains usable. */}
    }
  };
  document.head.append(sdk);
}
