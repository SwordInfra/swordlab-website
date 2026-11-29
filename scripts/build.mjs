import { readFile, writeFile, mkdir } from 'node:fs/promises';
const home = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const target = new URL('../public/products/weblibrary/', import.meta.url);
await mkdir(target, { recursive: true });
await writeFile(new URL('index.html', target), home.replace('https://swordlab.dev/"', 'https://swordlab.dev/products/weblibrary/"').replace('SwordLab - Software, designed with humanity', 'WebReader - SwordLab').replace('SwordLab creates software designed with humanity. Discover our products, starting with WebReader.', 'WebReader by SwordLab. Collect webpages and PDFs, organize your reading, and return to the ideas that matter.'));
