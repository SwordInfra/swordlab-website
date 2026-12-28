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
  const grouped=!!window.ornaOpening;
  const retain='retain/v1/initialize';
  function open(path,direct){
    const name=path.split('/')[3]||'cloud';
    const response=direct?window.ornaOpening:fetch(base+'console/v1/open/'+name,{
      credentials:'same-origin',cache:'no-store',redirect:'error',priority:'high'
    });
    delete window.ornaOpening;
    const task=response.then(async res=>{
      const result=await res.json();
      if(!res.ok)return {error:result,status:res.status};
      const owner=document.querySelector('[data-account-nav]')?.ornaOwner;
      if(!result.user?.emailVerified||!result.user.id||owner&&owner!==result.user.id){
        location.reload();
        throw Error('Account changed');
      }
      return result;
    });
    const until=performance.now()+5000;
    function project(op){
      const read=task.then(({user,reads,error,status})=>{
        if(op===session)return Response.json(user?{user}:null);
        if(error)return Response.json(error,{status});
        if(!Object.hasOwn(reads,op))return Response.json({error:'unavailable'},{status:503});
        return Response.json(reads[op]);
      });
      read.catch(()=>{});
      return {task:read,path,until};
    }
    if(direct)window.ornaHeader=project(session).task;
    if(name==='subscription'||name==='data')pending.set(session,project(session));
    if(name==='subscription')pending.set(base+'billing/v1/checkout',project('billing/v1/checkout'));
    if(['subscription','devices','cloud'].includes(name))pending.set(base+retain,project(retain));
    for(const op of routes.get(path))pending.set(base+op,project(op));
  }
  function start(path,direct=false,checkout=false){
    pending.clear();
    if(!routes.has(path)||document.hidden)return;
    if(grouped)return open(path,direct);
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
  window.ornaStartReads=(path,checkout,first=true)=>start(grouped||first?path:null,false,checkout);
  function discard(){pending.clear();delete window.ornaHeader;}
  document.addEventListener('visibilitychange',discard);
  window.addEventListener('pagehide',discard);
  if(!location.search)start(location.pathname,true,document.currentScript.hasAttribute('data-checkout'));
  window.ornaInitialReads=Promise.allSettled([...pending.values()].map(item=>item.task)).then(()=>{});
})();
