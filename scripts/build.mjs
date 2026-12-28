import "./build-console.mjs";
import { readFile, writeFile, mkdir } from 'node:fs/promises';
const home = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const target = new URL('../public/products/orna/', import.meta.url);
await mkdir(target, { recursive: true });
await writeFile(new URL('index.html', target), home.replace('https://swordlab.dev/"', 'https://swordlab.dev/products/orna/"').replace('SwordLab - Software, designed with humanity', 'Orna - SwordLab').replace('SwordLab creates software designed with humanity. Discover our products, starting with Orna.', 'Orna by SwordLab. Collect webpages and PDFs, organize your reading, and return to the ideas that matter.')
  .replace('class="menu-toggle"', 'class="menu-toggle" aria-current="page"')
  .replace('class="primary" href="/products/orna/">Explore Orna', 'class="primary" href="#features">Explore Orna')
  .replace('        <a class="nav-account" href="/account/">', '        <a class="nav-docs" href="/products/orna/documentation/">Documentation</a>\n        <a class="nav-pricing" href="/products/orna/pricing/">Pricing</a>\n        <a class="nav-download" href="/products/orna/download/"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>Install</a>\n        <a class="nav-account" href="/account/">'));

// Publish a fixed English legal reference from the same policy source.
// Do not load the locale bootstrap here: browser or saved language settings
// must never replace the authoritative English text at this stable URL.
const privacy = await readFile(new URL('../public/privacy/index.html', import.meta.url), 'utf8');
const englishPrivacy = new URL('../public/privacy/en/', import.meta.url);
const english = privacy
  .replace(/<script src="\/assets\/site-i18n(?:-catalog|-page)?\.js"><\/script>/g, '')
  .replace(/<p class="privacy-language-notice"[^>]*>[\s\S]*?<\/p>/, '<p class="privacy-language-notice">This is the authoritative English version of the Privacy Policy. <a href="/privacy/">View in your preferred language</a>.</p>');
await mkdir(englishPrivacy, { recursive: true });
await writeFile(new URL('index.html', englishPrivacy), english);
