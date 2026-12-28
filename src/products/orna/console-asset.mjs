// Only a public, fixed URL is inserted. The private response never enters
// HTML, caches, attributes, or the background panel preloader.
const pages=new Map(['cloud','reading','subscription','devices','authorizations','data']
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
