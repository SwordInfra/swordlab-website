import {liveBillingPage} from './live-billing-ui.mjs';
import {checkoutEnabled} from './billing.mjs';
import {liveConfiguration} from './paddle-live.mjs';
// Only a public, fixed URL is inserted. The private response never enters
// HTML, caches, attributes, or the background panel preloader.
export const pages=new Map(['cloud','reading','subscription','devices','authorizations','data']
  .map(view=>['/console/orna/'+(view==='cloud'?'':view+'/'),view]));
export function consoleDocument(path,html){
  const view=pages.get(path);
  if(!view)return html;
  const start=`<script data-orna-open>if(!document.hidden&&!location.search){window.ornaOpening=fetch("/api/products/orna/console/v1/open/${view}",{credentials:"same-origin",cache:"no-store",redirect:"error",priority:"high"});window.ornaOpening.catch(()=>{})}</script>`;
  return html
    .replace('<script src="/assets/orna-early.js"',start+'<script src="/assets/orna-presentation.js"')
    .replace('<script src="/assets/site-i18n-catalog.js"></script><script src="/assets/site-i18n.js"></script><script src="/assets/theme.js"></script>','')
    .replace('href="/assets/site.css"','href="/assets/orna-presentation.css"')
    .replace('<link rel="stylesheet" href="/assets/account.css"><link rel="stylesheet" href="/assets/orna-billing.css">','')
    .replace('<script src="/assets/site-i18n-page.js"></script>','<script>globalThis.SwordLabI18n.initPage()</script>')
    .replaceAll('fetchpriority="low" rel="modulepreload"','rel="modulepreload"');
}

export async function consoleAsset(request,env,url,response){
  if(request.method!=='GET'||!pages.has(url.pathname)||url.search||
     url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||!env.AUTH_DB||!(env.BETTER_AUTH_SECRET?.length>=32))return response;
  if(!response){
    const headers=new Headers(request.headers);
    headers.delete('if-none-match');headers.delete('if-modified-since');
    response=await env.ASSETS.fetch(new Request(request,{headers}));
  }
  if(response.status!==200||!response.headers.get('content-type')?.includes('text/html'))return response;
  const html=consoleDocument(url.pathname,await response.text());
  const headers=new Headers(response.headers);
  for(const name of ['content-length','content-encoding','etag','last-modified'])headers.delete(name);
  headers.set('Cache-Control','no-store');
  return new Response(html,{headers});
}

// Resolve flags at request time. Query-bearing callbacks, aliases and
// unconfigured environments retain the original asset handlers.
export function builtConsole(request,env,url,bundle){
  const path=url.pathname;
  if(!bundle||!pages.has(path)||url.search||request.method!=='GET'||
     url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||!env.AUTH_DB||!(env.BETTER_AUTH_SECRET?.length>=32))return null;
  let html=bundle.templates[path];
  if(pages.get(path)==='subscription'){
    html=liveBillingPage(path,html,{checkout:checkoutEnabled(env)&&liveConfiguration(env).ready});
  }
  if(!html)return null;
  html=consoleDocument(path,html);
  // The panel preloader parses markup only. Never duplicate inline assets
  // in its five background responses.
  if(request.headers.get('Sec-Fetch-Dest')!=='empty'){
    const modules=[...html.matchAll(/<script type="module" src="([^"]+)"/g)]
      .map(([,src])=>'<link rel="modulepreload" href="'+src+'">').join('');
    const imports=html.match(/<link rel="modulepreload" [^>]+>/g)??[];
    html=html.replace(/<link rel="modulepreload" [^>]+>/g,'')
      .replace(/<script src="\/assets\/orna-presentation\.js"( data-checkout)?><\/script>/,
        (_,flag='')=>modules+imports.join('')+'<script'+flag+'>'+bundle.script+'</script>')
      .replace('<link rel="stylesheet" href="/assets/orna-presentation.css">',()=>'<style>'+bundle.style+'</style>')
      .replace('<script src="/assets/site.js" defer></script>','')
      .replace('</body>',()=>'<script>'+bundle.header+'</script></body>');
  }
  return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
}
