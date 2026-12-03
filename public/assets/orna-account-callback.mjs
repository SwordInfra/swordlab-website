// Preserve the exact existing server callback and PKCE protocol. New versions
// watch only their own normal tab; a same-document fragment never reaches the server.
export function accountCallbackDestination(redirect,authorize,transport){
  const target=new URL(redirect);
  const expected='https://'+authorize.client_id+'.chromiumapp.org/swordlab';
  const callbackParams=target.searchParams;
  if(target.origin+target.pathname!==expected||target.username||target.password||
    target.hash||callbackParams.getAll('state').length!==1||callbackParams.get('state')!==authorize.state||
    callbackParams.getAll('code').length!==1||!/^[A-Za-z0-9_-]{43}$/.test(callbackParams.get('code')||'')||
    callbackParams.has('error'))throw new Error('Invalid callback');
  return transport==='tab'?'#orna-callback='+encodeURIComponent(target.href):target.href;
}
