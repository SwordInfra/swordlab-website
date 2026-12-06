import {pdfUsageSql} from './storage-quota.mjs';
// Internal design-review surface. The caller MUST verify the existing admin
// Access JWT before invoking this module. No preview assets live in public/.
import {pricing,trial,subscription,css} from '../../../previews/orna-billing/content.mjs';
export const previewBase='/admin/orna/preview/';
const prefix=previewBase;
const headers={'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const response=(request,body,type='text/html; charset=utf-8',status=200)=>new Response(request.method==='HEAD'?null:body,{status,headers:{...headers,'Content-Type':type}});
const text=(request,body,status)=>response(request,body,'text/plain; charset=utf-8',status);
const banner=`<nav class="billing-preview-banner" aria-label="Internal preview"><a href="/admin/orna/">← Admin</a><a href="${prefix}">Commercialization preview</a><a href="${prefix}pricing/">Pricing</a><a href="${prefix}install/">Install</a><a href="${prefix}subscription/">Subscription</a><a href="${prefix}paddle/">Paddle Sandbox</a><span>Private · Read-only preview</span></nav>`;
const decorate=html=>html
  .replace(/<head>/,'<head><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">')
  .replace(/<link rel="canonical"[^>]*>/g,'')
  .replace('</head>',`<link rel="stylesheet" href="${prefix}billing.css"></head>`)
  .replace(/<body[^>]*>/,match=>match+banner)
  .replaceAll('href="/products/orna/pricing/"',`href="${prefix}pricing/"`)
  .replaceAll('href="/products/orna/download/"',`href="${prefix}install/"`)
  .replaceAll('href="/console/orna/subscription/"',`href="${prefix}subscription/"`);
async function template(env,request,path){
  const r=await env.ASSETS.fetch(new Request(new URL(path,request.url)));
  if(!r.ok)throw Error('preview template unavailable');
  return r.text();
}
const stripInstaller=html=>html.replace(/<script src="\/assets\/orna-crx-install[^"]*" type="module"><\/script>/,'');
const insertPricingNav=html=>html.includes('class="nav-pricing"')?html:html.replace('<a class="nav-download"',`<a class="nav-pricing" href="${prefix}pricing/">Pricing</a><a class="nav-download"`);
function installPreview(html){
  return stripInstaller(insertPricingNav(html)).replace(/<aside class="billing-install-trial" data-prelaunch-trial[\s\S]*?<\/aside>/,'')
    .replace('data-state="loading"','data-state="install" data-platform="macos"')
    .replace('id="crx-browser-logo" width="38" height="38" alt="" hidden','id="crx-browser-logo" src="/assets/browser-edge.svg" width="38" height="38" alt=""')
    .replace('id="crx-browser-name">Your browser','id="crx-browser-name">Microsoft Edge')
    .replace('id="crx-platform">Detecting your device…','id="crx-platform">macOS')
    .replace('id="crx-detected" class="crx-detected" hidden','id="crx-detected" class="crx-detected"')
    .replace('data-crx-step="loading" class="crx-step crx-centered"','data-crx-step="loading" class="crx-step crx-centered" hidden')
    .replace('data-crx-step="install" class="crx-step" hidden','data-crx-step="install" class="crx-step"')
    .replace('id="crx-install-link" class=','id="crx-install-link" aria-disabled="true" class=')
    .replace(/<title>[^<]*<\/title>/,'<title>Install Orna — Private preview</title>')
    .replace('data-crx-go="install-back"','data-crx-go="install-back" disabled')
    .replace(/(<\/section>)(\s*<\/main>)/,'$1'+trial+'$2');
}
const hub=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Orna commercialization preview</title><script src="/assets/theme.js"></script><link rel="stylesheet" href="/assets/site.css"></head><body><main class="shell billing-page"><header class="billing-intro"><div class="product-brand"><img src="/assets/orna.png" width="46" height="46" alt=""><span>Orna</span></div><h1>Commercialization <em>preview.</em></h1><p>Internal review only. Public purchases and trial activation remain disabled.</p></header><div class="billing-grid"><article class="billing-plan"><h2>Pricing</h2><p>Free, Plus and Pro plans.</p><a class="secondary" href="${prefix}pricing/">Open preview</a></article><article class="billing-plan"><h2>Install</h2><p>Seven-day Pro trial offer.</p><a class="secondary" href="${prefix}install/">Open preview</a></article><article class="billing-plan"><h2>Subscription</h2><p>Plan layout and read-only production usage.</p><a class="secondary" href="${prefix}subscription/">Open preview</a></article></div></main></body></html>`;
async function actualUsage(env,userId){
  if(!userId)return null;
  const row=await env.AUTH_DB.prepare(`SELECT ${pdfUsageSql('u.id')} AS storage_bytes,
    (SELECT COUNT(*) FROM orna_library l WHERE l.user_id=u.id AND json_extract(l.payload,'$.kind')='record') AS records
    FROM user u WHERE u.id=? AND u.emailVerified=1`).bind(userId).first();
  if(!row)return null;
  if(!Number.isSafeInteger(row.storage_bytes)||row.storage_bytes<0||!Number.isSafeInteger(row.records)||row.records<0)throw Error('invalid usage');
  return row;
}
const fmt=n=>n.toLocaleString('en-US',{maximumFractionDigits:3});
function subscriptionPreview(html,usage){
  let fragment=subscription.replace('Current plan','Preview plan').replace('Orna Plus','Orna Plus (example)')
    .replace('6.4 / 20 GB',usage?fmt(usage.storage_bytes/1e9)+' / 20 GB':'— / 20 GB')
    .replace('max="20" value="6.4"',usage?'max="20000000000" value="'+Math.min(usage.storage_bytes,20e9)+'"':'max="20" value="0"')
    .replace('328 / 1,000',usage?fmt(usage.records)+' / 1,000':'— / 1,000')
    .replace('max="1000" value="328"','max="1000" value="'+Math.min(usage?.records??0,1000)+'"')
    .replace('2 / 3','Not implemented')
    .replace('<progress aria-label="Connected devices" max="3" value="2"></progress>','')
    .replace('Illustrative usage · Not connected to an account or billing service.',usage?'Live production usage for your signed-in account. Plan and limits are illustrative; no billing or entitlement changes.':'Sign in to your SwordLab account to view your actual cloud usage. Plan and limits are illustrative.')
    .replace('class="settings-card billing-subscription"','class="settings-card billing-subscription" data-preview-usage');
  if(!usage)fragment=fragment.replace('</section>','<p class="billing-preview-note"><a href="/account/">Sign in to SwordLab</a>, then return to this preview.</p></section>');
  return html.replace(/<a class="settings-nav-item" href="\/console\/orna\/(?:subscription|devices)\/">(?:<img[^>]*>)?[^<]*<\/a>/g,'').replace(/<main\b[\s\S]*?<\/main>/,fragment)
    .replace(/<dialog\b[\s\S]*?<\/dialog>/,'')
    .replace(/<script type="module" src="\/assets\/orna-settings.js"><\/script>/,'')
    .replace(/<title>[^<]*<\/title>/,'<title>Orna Subscription — Private preview</title>')
    .replace('href="/console/orna/" aria-current="page"','href="/console/orna/"')
    .replace('</nav>\n    </aside>',`<span class="settings-nav-item billing-device-placeholder" aria-disabled="true">Devices</span><a class="settings-nav-item" href="${prefix}subscription/" aria-current="page">Subscription</a></nav>\n    </aside>`);
}
const extraCss=`\n.billing-preview-banner { display:flex; align-items:center; flex-wrap:wrap; justify-content:center; gap:8px 20px; padding:10px 16px; background:var(--surface-raised); border-bottom:1px solid var(--line-strong); color:var(--muted-strong); font-size:13px; } .billing-preview-banner a { color:var(--accent); } .billing-preview-banner span { font-weight:650; } .billing-preview-note a { color:var(--accent); text-decoration:underline; }\n`;
export async function privatePreviewRequest(request,env,userId=null){
  if(!['GET','HEAD'].includes(request.method))return text(request,'Method not allowed',405);
  const path=new URL(request.url).pathname;
  if(path===prefix.slice(0,-1))return new Response(null,{status:302,headers:{...headers,Location:prefix}});
  if(path===prefix)return response(request,decorate(hub));
  if(path===prefix+'billing.css')return response(request,css+extraCss,'text/css; charset=utf-8');
  if(path===prefix+'pricing/'){
    let html=stripInstaller(insertPricingNav(await template(env,request,'/products/orna/download/')))
      .replace(/<main\b[\s\S]*?<\/main>/,pricing)
      .replace(/<title>[^<]*<\/title>/,'<title>Orna Pricing — Private preview</title>')
      .replace('class="nav-pricing"','class="nav-pricing" aria-current="page"')
      .replace('class="nav-download" href="/products/orna/download/" aria-current="page"','class="nav-download" href="/products/orna/download/"');
    return response(request,decorate(html));
  }
  if(path===prefix+'install/')return response(request,decorate(installPreview(await template(env,request,'/products/orna/download/'))));
  if(path===prefix+'subscription/')return response(request,decorate(subscriptionPreview(await template(env,request,'/console/orna/'),await actualUsage(env,userId))));
  return text(request,'Not found',404);
}
