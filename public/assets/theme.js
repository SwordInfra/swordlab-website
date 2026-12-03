(() => {
  const key = 'swordlab-theme';
  const root = document.documentElement;
  const media = matchMedia('(prefers-color-scheme: light)');
  let preference;
  try { preference = localStorage.getItem(key); } catch {}
  const saved = () => preference === 'light' || preference === 'dark';
  function apply(theme) {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'light' ? '#f8f5fc' : '#181222';
    const next = theme === 'light' ? 'dark' : 'light';
    document.querySelectorAll('.theme-toggle').forEach(button => {
      const label=next==='light'?'Switch to light mode':'Switch to dark mode';
      if (globalThis.SwordLabI18n) {
        globalThis.SwordLabI18n.bindAttribute(button,'aria-label',label);
        globalThis.SwordLabI18n.bindAttribute(button,'title',label);
      } else { button.setAttribute('aria-label',label); button.title=label; }
    });
  }
  apply(saved() ? preference : media.matches ? 'light' : 'dark');
  document.addEventListener('DOMContentLoaded', () => {
    apply(root.dataset.theme);
    document.querySelectorAll('.theme-toggle').forEach(button => {
      button.addEventListener('click', () => {
        preference = root.dataset.theme === 'dark' ? 'light' : 'dark';
        apply(preference);
        try { localStorage.setItem(key, preference); } catch {}
      });
    });
  });
  media.addEventListener('change', event => {
    if (!saved()) apply(event.matches ? 'light' : 'dark');
  });
})();
