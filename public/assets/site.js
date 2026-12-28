const menu = document.querySelector('.product-menu');
if (menu) {
  const button = menu.querySelector('button');
  const panel = menu.querySelector('#product-list');
  function setOpen(open) {
    button.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
  }
  button.addEventListener('click', () => setOpen(panel.hidden));
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      setOpen(false);
      button.focus();
    }
  });
  menu.addEventListener('focusout', event => {
    if (!menu.contains(event.relatedTarget)) setOpen(false);
  });
}


// Public pages are static, so read the real HttpOnly-cookie session before
// deciding which account links to render. Never cache identity in storage.
const accountNav = document.querySelector('[data-account-nav]');
if (accountNav) {
  const guests = accountNav.querySelectorAll('.nav-account');
  const consoleLink = accountNav.querySelector('.nav-console');
  const profile = accountNav.querySelector('.nav-profile');
  const name = profile.querySelector('.nav-profile-name');
  let requestId = 0;
  accountNav.dataset.sessionState = 'loading';
  function renderAccount(user) {
    const signedIn = user?.emailVerified === true && typeof user.name === 'string' && user.name.trim().length > 0;
    if(document.body?.classList?.contains('account-page')&&document.querySelector('.orna-settings-layout')){
      const owner=signedIn?user.id:null;
      if(accountNav.ornaOwner&&accountNav.ornaOwner!==owner){
        document.querySelector('.orna-settings-layout').hidden=true;
        location.reload();
        return;
      }
      accountNav.ornaOwner=owner;
    }
    for (const link of guests) link.hidden = signedIn;
    consoleLink.hidden = profile.hidden = !signedIn;
    name.textContent = signedIn ? user.name : '';
    name.title = name.textContent;
    if (globalThis.SwordLabI18n) {
      if (signedIn) globalThis.SwordLabI18n.bindAttribute(profile,'aria-label','Account: {0}',user.name);
      else globalThis.SwordLabI18n.bindAttribute(profile,'aria-label','Account');
    } else profile.setAttribute('aria-label', signedIn ? 'Account: ' + user.name : 'Account');
    accountNav.dataset.sessionState = signedIn ? 'signed-in' : 'guest';
  }
  async function refreshAccount() {
    const id = ++requestId;
    let user = null, shared;
    delete window.ornaInitialSession;
    try {
      const opening=id===1?window.ornaHeader:null;
      delete window.ornaHeader;
      const pending = (opening??(globalThis.ornaRead??fetch)('/api/auth/get-session', {
        credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5000)
      })).then(response=>{
        if(id===requestId)delete window.ornaInitialSession;
        return {response,copy:shared?response.clone():null};
      });
      // Only the initial page load can join this request. Restores, retries
      // and billing actions must always revalidate with the server.
      if(!opening&&id===1&&document.body?.dataset?.shareSession==='initial'){
        window.ornaInitialSession=()=>{
          delete window.ornaInitialSession;
          shared=true;
          return pending.then(({copy})=>{
            if(id!==requestId)throw Error('Session changed');
            return copy;
          });
        };
      }
      const {response}=await pending;
      if(response.ok)user=(await response.json())?.user;
    } catch { /* Public navigation must remain usable if auth is unavailable. */ }
    if (id === requestId) {
      delete window.ornaInitialSession;
      renderAccount(user);
    }
  }
  // A restored page or a tab revisited after signing in/out elsewhere needs
  // a fresh server session; late responses must not overwrite newer state.
  window.addEventListener('pageshow', event => { if (event.persisted) refreshAccount(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshAccount();
  });
  refreshAccount();
}
