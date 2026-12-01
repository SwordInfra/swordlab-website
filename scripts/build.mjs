import { readFile, writeFile, mkdir } from 'node:fs/promises';
const home = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const target = new URL('../public/products/orna/', import.meta.url);
await mkdir(target, { recursive: true });
await writeFile(new URL('index.html', target), home.replace('https://swordlab.dev/"', 'https://swordlab.dev/products/orna/"').replace('SwordLab - Software, designed with humanity', 'Orna - SwordLab').replace('SwordLab creates software designed with humanity. Discover our products, starting with Orna.', 'Orna by SwordLab. Collect webpages and PDFs, organize your reading, and return to the ideas that matter.')
  .replace('class="primary" href="/products/orna/">Explore Orna', 'class="primary" href="#features">Explore Orna')
  .replace('        <a class="nav-account" href="/account/">', '        <a class="nav-docs" href="/products/orna/documentation/">Documentation</a>\n        <a class="nav-download" href="/products/orna/download/"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>Download</a>\n        <a class="nav-account" href="/account/">'));
