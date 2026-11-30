import { mkdir, copyFile, rm } from 'node:fs/promises';
const target = new URL('../.wrangler/brand-assets/', import.meta.url);
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await copyFile(new URL('../public/assets/swordlab-email.png', import.meta.url), new URL('swordlab-email.png', target));
