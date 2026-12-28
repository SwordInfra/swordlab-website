// Reuse the six existing standalone pages. Only trusted, same-origin console
// markup is mounted. The module allowlist is independent of fetched HTML.
const root='/console/orna/';
// Literal imports let the production build keep one copy of shared modules
// while evaluating a panel only when it is mounted. Standalone pages still
// load their initial module via their own HTML.
const embedded=!!document.querySelector('script[data-orna-views]');
const routes=new Map([
  ['', {'orna-settings.js':()=>import('./orna-settings.js')}],
  ['reading/', {'orna-translation-settings.js':()=>import('./orna-translation-settings.js')}],
  ['subscription/', {'orna-live-billing.js':()=>import('./orna-live-billing.js')}],
  ['devices/', {'orna-devices.js':()=>import('./orna-devices.js')}],
  ['authorizations/', {'orna-authorizations.js':()=>import('./orna-authorizations.js')}],
  ['data/', {'orna-data-export.mjs':()=>import('./orna-data-export.mjs'),
    'orna-data-clear.mjs':()=>import('./orna-data-clear.mjs')}]
].map(([path,modules])=>[root+path,modules]));
function mount(path,entry){
  entry.loading=Promise.all(Object.values(routes.get(path)).map(load=>load()))
    .finally(()=>{entry.loading=null;});
  return entry.loading;
}
const layout=document.querySelector('.orna-settings-layout');
const sidebar=layout.querySelector('aside');
const account=document.querySelector('[data-account-nav]');
const pages=new Map(),pending=new Map();
const ttl=30000;
let sequence=0,active=location.pathname,checkoutEnabled=false;

function register(path,main,title){
  const entry={main,title,last:performance.now()};
  pages.set(path,entry);
  return entry;
}
const initial=register(active,layout.querySelector('main'),SwordLabI18n.initialTitle||document.title);

if(embedded)void mount(active,initial);

function prepare(path){
  if(!pending.has(path)){
    if(!embedded)for(const name of Object.keys(routes.get(path))){
      const link=document.createElement('link');
      link.rel='modulepreload';link.href='/assets/'+name;
      document.head.append(link);
    }
    const request=fetch(path,{credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(8000)})
      .then(async response=>{
        if(!response.ok||!response.headers.get('content-type')?.includes('text/html'))throw Error();
        const doc=new DOMParser().parseFromString(await response.text(),'text/html');
        const main=doc.querySelector('main.orna-settings-main');
        if(!main||!doc.querySelector('script[src="/assets/orna-console.mjs"],script[data-orna-views]'))throw Error();
        if(path===root+'subscription/')checkoutEnabled=main.querySelector('[data-live-billing]')?.dataset.checkoutEnabled==='true';
        return {main,title:doc.title,dialogs:[...doc.querySelectorAll('body > dialog')]};
      }).catch(()=>{pending.delete(path);return null;});
    pending.set(path,request);
  }
  return pending.get(path);
}
function linkPath(event){
  const link=event.target.closest('a.settings-nav-item');
  if(!link||link.target||link.hasAttribute('download'))return;
  const path=link.getAttribute('href');
  if(routes.has(path))return path;
}
for(const type of ['pointerover','focusin'])sidebar.addEventListener(type,event=>{
  const path=linkPath(event);
  if(path&&!pages.has(path))void prepare(path);
});

function locked(){
  return document.querySelector('dialog[open]')||pages.get(active).main.ornaView?.locked?.();
}
async function navigate(path,push){
  const ticket=++sequence;
  if(path===active){window.ornaStartReads?.(null);return;}
  try{
    let next=pages.get(path);
    const first=!next;
    window.ornaStartReads?.(path,checkoutEnabled,first);
    const markup=first?await prepare(path):null;
    if(ticket!==sequence)return;
    if(locked()){
      if(!push)location.reload();
      return;
    }
    if(first){
      if(!markup)throw Error();
      const {main,title,dialogs}=markup;
      main.hidden=true;
      layout.append(main);
      document.body.append(...dialogs);
      for(const node of [main,...dialogs])SwordLabI18n.localizeStatic(node);
      next=register(path,main,title);
      pending.delete(path);
    }
    const previous=pages.get(active);
    previous.main.ornaView?.leave?.();
    previous.main.hidden=true;
    if(push)history.pushState(null,'',path);
    active=path;
    for(const a of sidebar.querySelectorAll('a.settings-nav-item')){
      if(a.getAttribute('href')===path)a.setAttribute('aria-current','page');
      else a.removeAttribute('aria-current');
    }
    SwordLabI18n.bindText(document.querySelector('title'),next.title);
    const warm=!!account.ornaOwner&&performance.now()-next.last<ttl;
    next.last=performance.now();
    next.main.hidden=false;
    window.scrollTo(0,0);
    if(first)await mount(path,next);
    else if(next.loading)await next.loading;
    else await next.main.ornaView.refresh(warm);
  }catch{
    if(ticket===sequence){
      if(location.pathname===path)location.reload();
      else location.assign(path);
    }
  }
}
sidebar.addEventListener('click',event=>{
  if(event.defaultPrevented||event.button!==0||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
  const path=linkPath(event);
  if(!path)return;
  event.preventDefault();
  if(!locked())void navigate(path,true);
});
window.addEventListener('popstate',()=>{
  if(!routes.has(location.pathname)||location.search)return location.reload();
  void navigate(location.pathname,false);
});

// Never reuse previously rendered panels across an account transition.
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    for(const page of pages.values())page.last=-Infinity;
  }
});

// Prepare only public markup and code. Never speculate about account data.
// Yield to the initial page and avoid background work on metered links.
function warmPanels(){
  const connection=navigator.connection;
  if(document.hidden||connection?.saveData||/2g/.test(connection?.effectiveType))return;
  for(const path of routes.keys())if(!pages.has(path))void prepare(path);
}
window.addEventListener('load',async()=>{
  await window.ornaInitialReads;
  if(window.requestIdleCallback)window.requestIdleCallback(warmPanels,{timeout:1200});
  else setTimeout(warmPanels,200);
},{once:true});
