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


const macDownload = document.querySelector('#orna-direct-download');
if (macDownload) {
  const status = document.querySelector('#orna-download-status');
  const version = document.querySelector('#orna-download-version');
  const unavailable = () => {
    if (status) status.textContent = 'Download temporarily unavailable. Please try again later.';
  };
  fetch('/api/products/orna/download/macos', { method: 'HEAD', cache: 'no-store' })
    .then(response => {
      if (response.ok && response.headers.get('content-type') === 'application/x-apple-diskimage') {
        if (version) {
          version.hidden = true;
          // A version lookup failure must never mislabel the native app version
          // as the extension version, or block an available installer.
          fetch('/api/products/orna/download/version', { cache: 'no-store' })
            .then(result => result.ok ? result.json() : null)
            .then(release => {
              if (release && /^(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}$/.test(release.version)) {
                version.textContent = '· v' + release.version;
                version.hidden = false;
              }
            })
            .catch(() => {});
        }
        macDownload.hidden = false;
        if (status) status.hidden = true;
      } else unavailable();
    })
    .catch(unavailable);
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
    for (const link of guests) link.hidden = signedIn;
    consoleLink.hidden = profile.hidden = !signedIn;
    name.textContent = signedIn ? user.name : '';
    name.title = name.textContent;
    if (signedIn) profile.setAttribute('aria-label', 'Account: ' + user.name);
    else profile.setAttribute('aria-label', 'Account');
    accountNav.dataset.sessionState = signedIn ? 'signed-in' : 'guest';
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
}
