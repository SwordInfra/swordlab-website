import { readFile, writeFile, mkdir } from 'node:fs/promises';
const home = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const target = new URL('../public/products/weblibrary/', import.meta.url);
await mkdir(target, { recursive: true });
await writeFile(new URL('index.html', target), home.replace('https://swordlab.dev/"', 'https://swordlab.dev/products/weblibrary/"').replace('SwordLab - Software, thoughtfully crafted', 'WebLibrary - SwordLab').replace('SwordLab creates thoughtfully crafted software for everyday life. Discover our products, starting with WebLibrary.', 'WebLibrary by SwordLab. Collect webpages and PDFs, organize your reading, and return to the ideas that matter.'));
