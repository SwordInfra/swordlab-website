import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import {pricing as pricingFragment,trial as trialFragment,subscription as subscriptionFragment,css as billingCss} from './content.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = new URL('../../public/', import.meta.url);
const css = '<link rel="stylesheet" href="/assets/orna-billing-preview.css">';
const nav = '<a class="nav-pricing" href="/products/orna/pricing/">Pricing</a>';
const navSubscription = '<a class="settings-nav-item" href="/console/orna/subscription/">Subscription</a>';
const navDevices = '<span class="settings-nav-item billing-device-placeholder" aria-disabled="true">Devices</span>';
function replaceOnce(source, pattern, replacement) {
  if (!source.match(pattern)) throw new Error('Preview insertion point missing: ' + pattern);
  return source.replace(pattern, replacement);
}
export async function buildBillingPreview() {
  // No output argument: always generate into a private disposable temp directory.
  // The deployment build never calls this module or reads this directory.
  const output = await mkdtemp(join(tmpdir(), 'orna-billing-preview-'));
  await cp(fileURLToPath(root), output, { recursive:true });
  const read = path => readFile(join(output, path), 'utf8');
  const write = async (path, html) => {
    await mkdir(join(output, path, '..'), { recursive:true });
    await writeFile(join(output, path), html);
  };
  const noIndex = html => html.replace(/<head>/, '<head><meta name="robots" content="noindex,nofollow">');
  const style = html => replaceOnce(html, /<\/head>/, css + '</head>');
  for (const path of ['products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html']) {
    const original = await read(path);
    await write(path, noIndex(original.includes('class="nav-pricing"') ? original : replaceOnce(original, /<a class="nav-download"/, nav + '<a class="nav-download"')));
  }
  const installPath = 'products/orna/download/index.html';
  const install = (await read(installPath)).replace(/<aside class="billing-install-trial" data-prelaunch-trial[\s\S]*?<\/aside>/,'');
  const trial = trialFragment;
  // Render a stable, inert example of the final install step for design review.
  // The original installer and its authorization logic are not changed.
  const installPreview = install
    .replace(/<script src="\/assets\/orna-crx-install[^"]*" type="module"><\/script>/, '')
    .replace('data-state="loading"', 'data-state="install" data-platform="macos"')
    .replace('id="crx-browser-logo" width="38" height="38" alt="" hidden', 'id="crx-browser-logo" src="/assets/browser-edge.svg" width="38" height="38" alt=""')
    .replace('id="crx-browser-name">Your browser', 'id="crx-browser-name">Microsoft Edge')
    .replace('id="crx-platform">Detecting your device…', 'id="crx-platform">macOS')
    .replace('id="crx-detected" class="crx-detected" hidden', 'id="crx-detected" class="crx-detected"')
    .replace('data-crx-step="loading" class="crx-step crx-centered"', 'data-crx-step="loading" class="crx-step crx-centered" hidden')
    .replace('data-crx-step="install" class="crx-step" hidden', 'data-crx-step="install" class="crx-step"')
    .replace('id="crx-install-link" class=', 'id="crx-install-link" aria-disabled="true" class=')
    .replace('data-crx-go="install-back"', 'data-crx-go="install-back" disabled');
  await write(installPath, style(replaceOnce(installPreview, /(<\/section>)(\s*<\/main>)/, '$1' + trial + '$2')));
  let pricing = install.replace(/<main\b[\s\S]*?<\/main>/, pricingFragment);
  pricing = pricing.replace(/<script src="\/assets\/orna-crx-install[^"]*" type="module"><\/script>/, '')
    .replace(/<title>[^<]*<\/title>/, '<title>Orna Pricing - SwordLab</title>')
    .replace(/<link rel="canonical"[^>]*>/, '')
    .replace('class="nav-pricing"', 'class="nav-pricing" aria-current="page"')
    .replace('class="nav-download" href="/products/orna/download/" aria-current="page"', 'class="nav-download" href="/products/orna/download/"');
  await write('products/orna/pricing/index.html', style(pricing));
  const consolePath = 'console/orna/index.html';
  const consolePage = await read(consolePath);
  const sidebar = html => replaceOnce(html.replace(/<a class="settings-nav-item" href="\/console\/orna\/(?:subscription|devices)\/">[^<]*<\/a>/g,''), /(<nav aria-label="Orna settings">[\s\S]*?)(<\/nav>)/, '$1' + navDevices + navSubscription + '$2');
  await write(consolePath, style(sidebar(consolePage)));
  let subscription = sidebar(consolePage).replace(/<main\b[\s\S]*?<\/main>/, subscriptionFragment)
    .replace(/<dialog\b[\s\S]*?<\/dialog>/, '')
    .replace(/<script type="module" src="\/assets\/orna-settings.js"><\/script>/, '')
    .replace(/<title>[^<]*<\/title>/, '<title>Orna Subscription - SwordLab</title>')
    .replace('href="/console/orna/" aria-current="page"', 'href="/console/orna/"')
    .replace('href="/console/orna/subscription/"', 'href="/console/orna/subscription/" aria-current="page"');
  await write('console/orna/subscription/index.html', style(subscription));
  await write('assets/orna-billing-preview.css', billingCss);
  return output;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = await buildBillingPreview();
  console.log('Preview files: ' + output);
  console.log('Serve locally: python3 -m http.server 8080 --bind 127.0.0.1 --directory ' + output);
}
