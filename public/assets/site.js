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
  const signupLink=accountNav.querySelector('.nav-signup');
  const profile = accountNav.querySelector('.nav-profile');
  const name = profile.querySelector('.nav-profile-name');
  let requestId = 0;
  accountNav.dataset.sessionState = 'loading';
  function renderAccount(user) {
    const signedIn = user?.emailVerified === true && typeof user.name === 'string' && user.name.trim().length > 0;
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
  async function refreshRegistrationEntry() {
    if(!signupLink)return;
    try{
      const response=await fetch('/api/account/config',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(!response.ok)return;
      const config=await response.json(),waiting=config.registrationMode==='waitlist';
      signupLink.href=waiting?'/account/?mode=waitlist':'/account/?mode=signup';
      accountNav.classList.toggle('nav-waitlist',waiting);
      if(globalThis.SwordLabI18n)globalThis.SwordLabI18n.bindText(signupLink,waiting?'Early Access':'Sign up');
      else signupLink.textContent=waiting?'Early Access':'Sign up';
    }catch{/* The existing registration link remains a safe fallback. */}
  }
  async function refreshAccount() {
    const id = ++requestId;
    let user = null;
    try {
      const response = await fetch('/api/auth/get-session', {
        credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5000)
      });
      if (response.ok) user = (await response.json())?.user;
    } catch { /* Public navigation must remain usable if auth is unavailable. */ }
    if (id === requestId) renderAccount(user);
  }
  // A restored page or a tab revisited after signing in/out elsewhere needs
  // a fresh server session; late responses must not overwrite newer state.
  window.addEventListener('pageshow', event => { if (event.persisted) refreshAccount(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshAccount();
  });
  refreshAccount();
  refreshRegistrationEntry();
}
