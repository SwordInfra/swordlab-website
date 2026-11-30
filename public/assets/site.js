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
          version.textContent = 'DMG installer';
          // A version lookup failure must never mislabel the native app version
          // as the extension version, or block an available installer.
          fetch('/api/products/orna/download/version', { cache: 'no-store' })
            .then(result => result.ok ? result.json() : null)
            .then(release => {
              if (release && /^(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}$/.test(release.version)) {
                version.textContent = 'Version ' + release.version + ' · DMG';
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
