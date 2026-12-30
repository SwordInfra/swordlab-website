// This page only hosts the public verification widget. Account data stays
// in the caller. The existing signup and waitlist routes validate the proof.
export async function verifyAccount(win) {
  const channel=win.webkit?.messageHandlers?.accountVerification;
  if(!channel||win.top!==win||win.location.search||win.location.hash)return;
  let complete=false;
  function finish(proof=''){
    if(complete)return;
    complete=true;
    channel.postMessage(typeof proof==='string'&&proof.length<=2048?proof:'');
  }
  const fail=()=>finish();
  try{
    const config=await win.fetch('/api/account/config',{credentials:'omit',cache:'no-store',redirect:'error'});
    if(!config.ok)return fail();
    const {turnstileSiteKey}=await config.json();
    if(!turnstileSiteKey||typeof turnstileSiteKey!=='string')return fail();
    const script=win.document.createElement('script');
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onerror=fail;
    script.onload=()=>{
      try{
        win.turnstile.render('#challenge',{
          sitekey:turnstileSiteKey,theme:'auto',size:win.innerWidth<316?'compact':'normal',
          callback:finish,'error-callback':fail,'expired-callback':fail,'timeout-callback':fail
        });
      }catch{fail();}
    };
    win.document.head.append(script);
  }catch{fail();}
}

if(typeof window!=='undefined')void verifyAccount(window);
