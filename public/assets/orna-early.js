// Start only the requested view's reads, before the blocking translation
// catalog (direct entry) or the panel download (first sidebar visit).
(()=>{
  const base='/api/products/orna/',session='/api/auth/get-session';
  const routes=new Map([
    ['/console/orna/',['settings','billing/v1/cloud-usage']],
    ['/console/orna/reading/',['translation/config']],
    ['/console/orna/subscription/',['billing/v1/trial']],
    ['/console/orna/devices/',['devices']],
    ['/console/orna/authorizations/',['storage-auth/v1/connections']],
    ['/console/orna/data/',['data/v1/clear']]
  ]);
  const pending=new Map();
  function start(path,direct=false,checkout=false){
    pending.clear();
    if(!routes.has(path)||document.hidden)return;
    const urls=routes.get(path).map(op=>base+op);
    if(direct)urls.push(session);
    if(checkout&&path==='/console/orna/subscription/')urls.push(base+'billing/v1/checkout');
    const until=performance.now()+5000;
    for(const url of urls){
      const task=fetch(url,{credentials:'same-origin',cache:'no-store',redirect:'error',
        ...(url===session?{signal:AbortSignal.timeout(5000)}:{})});
      task.catch(()=>{}); // A superseded navigation might never consume it.
      pending.set(url,{task,path,until});
    }
  }
  window.ornaRead=(url,options)=>{
    const item=pending.get(url);
    if(item){
      pending.delete(url);
      if(item.path===location.pathname&&performance.now()<item.until&&
        (!options?.method||options.method==='GET'))return item.task;
    }
    return fetch(url,options);
  };
  window.ornaStartReads=(path,checkout)=>start(path,false,checkout);
  document.addEventListener('visibilitychange',()=>pending.clear());
  window.addEventListener('pagehide',()=>pending.clear());
  if(!location.search)start(location.pathname,true,document.currentScript.hasAttribute('data-checkout'));
  window.ornaInitialReads=Promise.allSettled([...pending.values()].map(item=>item.task)).then(()=>{});
})();
