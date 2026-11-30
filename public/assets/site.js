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
  fetch('/api/products/orna/download/macos', { method: 'HEAD', cache: 'no-store' })
    .then(response => {
      if (response.ok && response.headers.get('content-type') === 'application/x-apple-diskimage') macDownload.hidden = false;
    })
    .catch(() => {}); // No public link until the signed release is available.
}
