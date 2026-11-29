import { readFile, writeFile, mkdir } from 'node:fs/promises';
const home = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const target = new URL('../public/products/orna/', import.meta.url);
await mkdir(target, { recursive: true });
await writeFile(new URL('index.html', target), home.replace('https://swordlab.dev/"', 'https://swordlab.dev/products/orna/"').replace('SwordLab - Software, designed with humanity', 'Orna - SwordLab').replace('SwordLab creates software designed with humanity. Discover our products, starting with Orna.', 'Orna by SwordLab. Collect webpages and PDFs, organize your reading, and return to the ideas that matter.'));

// Preserve the previous permanent URL as a compatibility alias, with the new canonical URL.
const legacy = new URL('../public/products/weblibrary/', import.meta.url);
await mkdir(legacy, { recursive: true });
await writeFile(new URL('index.html', legacy), await readFile(new URL('index.html', target), 'utf8'));
